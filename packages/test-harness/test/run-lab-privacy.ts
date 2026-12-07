import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseStrictJson } from "@latchmap/adapters/contracts";
import {
  verifyWriteBoundary,
  writeBoundary,
} from "../../../tools/privacy-write-boundary.ts";
import {
  assertPasskeys,
  authenticator,
  creationOptions,
  csrfCookie,
  es256,
  json,
  object,
  requestOptions,
  rs256,
  sessionCookie,
  sessionHeaders,
  type Session,
} from "./lab-software-fixture.ts";

const labEntry = fileURLToPath(
  new URL("../../../apps/reference-rp/src/main.ts", import.meta.url),
);
const env = { PATH: process.env.PATH, PG17_BINDIR: process.env.PG17_BINDIR };
const labPath = /^\/tmp\/latchmap-lab-[A-Za-z0-9]+$/u;
const originPattern = /^http:\/\/localhost:([1-9]\d{0,4})$/u;
const nssSockets = ["/run/nscd/socket", "/var/run/nscd/socket"];
const stages = [
  "setup",
  "private-storage",
  "server-start",
  "bootstrap",
  "rejected-registration",
  "signed-registration",
  "rejected-proof",
  "signed-proof",
  "rejected-session",
  "public-output",
  "server-stop",
  "lab-reset",
  "log-output",
] as const;
type Stage = (typeof stages)[number];

function privatePath(path: string, kind: "directory" | "file" | "socket") {
  const info = lstatSync(path);
  assert.equal(info.uid, process.getuid?.());
  assert.equal(info.mode & 0o777, kind === "file" ? 0o600 : 0o700);
  assert(
    kind === "directory"
      ? info.isDirectory()
      : kind === "file"
        ? info.isFile()
        : info.isSocket(),
  );
}

async function runLane(scratch: string, seed: string) {
  let stage: Stage = "setup";
  let failure: Stage | undefined;
  let directory: string | undefined;
  let stop: (() => Promise<void>) | undefined;
  assert(/^\/tmp\/latchmap-lab-privacy-[A-Za-z0-9]{6}$/u.test(scratch));
  assert(/^[a-f0-9]{24}$/u.test(seed));
  privatePath(scratch, "directory");
  const logs: string[][] = [];
  let checkServerLogs: (() => void) | undefined;
  const secrets = [seed];
  const scrubbed = (output: string) => {
    assert(secrets.every((secret) => !output.includes(secret)));
  };
  const noteFailure = () => {
    failure ??= stage;
  };
  const lab = (...args: string[]) => {
    const result = spawnSync(process.execPath, [labEntry, ...args], {
      env,
      encoding: "utf8",
      timeout: 35_000,
    });
    logs.push([result.stdout ?? ""], [result.stderr ?? ""]);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    return result.stdout.trim();
  };

  try {
    const path = lab("init");
    assert(labPath.test(path));
    directory = path;
    writeFileSync(join(scratch, "directory"), path, {
      flag: "wx",
      mode: 0o600,
    });

    stage = "private-storage";
    privatePath(path, "directory");
    privatePath(join(path, "data"), "directory");
    privatePath(join(path, "socket"), "directory");
    privatePath(join(path, "socket", ".s.PGSQL.5432"), "socket");
    const status: unknown = JSON.parse(lab("inspect", path));
    assert.deepEqual(status, { postgres: "running", marker: "verified" });

    stage = "server-start";
    const server = spawn(
      process.execPath,
      [labEntry, "serve", path, "--port", "0"],
      {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const capture = (stream: typeof server.stdout) => {
      const chunks: string[] = [];
      logs.push(chunks);
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => chunks.push(chunk));
      return chunks;
    };
    const serverOut = capture(server.stdout);
    const serverErr = capture(server.stderr);
    const lines = createInterface({ input: server.stdout });
    const closed: Promise<readonly unknown[]> = once(server, "close");
    stop = async () => {
      server.kill("SIGTERM");
      lines.close();
      const [exitCode] = await closed;
      assert.equal(exitCode, 0);
    };
    const readiness: readonly unknown[] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(10_000) }),
      closed.then(() => []),
    ]);
    const [origin] = readiness;
    assert(typeof origin === "string");
    const port = originPattern.exec(origin)?.[1];
    assert(port !== undefined && Number(port) <= 65_535);
    writeFileSync(join(scratch, "port"), port, { flag: "wx", mode: 0o600 });
    checkServerLogs = () => {
      assert.equal(serverOut.join(""), `${origin}\n`);
      assert.equal(serverErr.join(""), "");
    };

    const http = async (
      route: string,
      body?: object,
      headers?: Partial<Session>,
    ) => {
      // Use the literal listener address. Keep the WebAuthn origin and Host.
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const receiver = Promise.withResolvers<IncomingMessage>();
      request(
        {
          hostname: "127.0.0.1",
          port,
          path: route,
          agent: false,
          method: body === undefined ? "GET" : "POST",
          headers: {
            host: `localhost:${port}`,
            origin,
            ...(payload === undefined
              ? {}
              : {
                  "content-type": "application/json",
                  "content-length": Buffer.byteLength(payload),
                }),
            ...headers,
          },
          signal: AbortSignal.timeout(5_000),
        },
        receiver.resolve,
      )
        .once("error", receiver.reject)
        .end(payload);
      const incoming = await receiver.promise;
      const responseHeaders = new Headers();
      for (const [key, values] of Object.entries(incoming.headersDistinct)) {
        for (const value of values ?? []) {
          assert(
            !key.includes(seed) &&
              !value.includes(seed) &&
              !value.includes(path),
          );
          responseHeaders.append(key, value);
        }
      }
      const payloadText = await text(incoming);
      assert(!payloadText.includes(seed) && !payloadText.includes(path));
      assert(incoming.statusCode !== undefined);
      const response = new Response(payloadText || null, {
        status: incoming.statusCode,
        headers: responseHeaders,
      });
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response;
    };
    const checkOutput = async (response: Response) => {
      for (const [name, value] of response.headers) {
        scrubbed(name);
        scrubbed(value);
      }
      const output = await response.text();
      scrubbed(output);
      return output;
    };
    const reject = async (response: Response, status: 400 | 403) => {
      const body: unknown = JSON.parse(await checkOutput(response));
      assert.equal(response.status, status);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal(response.headers.has("location"), false);
      assert.deepEqual(body, {
        error: status === 400 ? "bad_request" : "denied",
      });
    };
    const credentialView = async (headers: Session) => {
      const view = await http("/credentials", undefined, headers);
      assert.equal(view.status, 200);
      return object(JSON.parse(await checkOutput(view)));
    };
    const rememberSession = async (response: Response) => {
      const session = await sessionHeaders(response.clone());
      const tokens = new Map<string, string>();
      for (const cookie of response.headers.getSetCookie()) {
        const match = /^([^=;]+)=([A-Za-z0-9_-]{43})(;.*)$/u.exec(cookie);
        const name = match?.[1];
        const token = match?.[2];
        assert(
          (name === sessionCookie || name === csrfCookie) &&
            token !== undefined &&
            !tokens.has(name),
        );
        tokens.set(name, token);
      }
      assert.equal(tokens.size, 2);
      assert.notEqual(tokens.get(sessionCookie), tokens.get(csrfCookie));
      assert.equal(tokens.get(csrfCookie), session["x-latchmap-csrf"]);
      secrets.push(...tokens.values());
      for (const [name, value] of response.headers) {
        scrubbed(name);
        if (name !== "set-cookie") scrubbed(value);
      }
      for (const cookie of response.headers.getSetCookie())
        scrubbed(cookie.slice(cookie.indexOf(";")));
      const raw = await response.text();
      const body = object(parseStrictJson(Buffer.from(raw)));
      const csrf = session["x-latchmap-csrf"];
      assert.equal(body.csrf, csrf);
      scrubbed(raw.replace(JSON.stringify(csrf), "null"));
      scrubbed(JSON.stringify({ ...body, csrf: null }));
      return session;
    };

    stage = "bootstrap";
    const codeFile = lab("bootstrap", path);
    assert.equal(dirname(codeFile), path);
    privatePath(codeFile, "file");
    const code = readFileSync(codeFile, "utf8").trim();
    assert(code.length > 0);
    secrets.push(code);
    const bootstrap = await rememberSession(
      await http("/bootstrap/redeem", { code }),
    );

    stage = "rejected-registration";
    await reject(
      await http(
        "/registration/options",
        { consent: true, name: `name-${seed}` },
        bootstrap,
      ),
      400,
    );
    const options = creationOptions(
      (
        await json(
          await http("/registration/options", { consent: true }, bootstrap),
        )
      ).options,
      [es256, rs256],
      [],
    );
    secrets.push(options.challenge, options.user.id);
    const driver = authenticator(origin, "ES256");
    await reject(
      await http(
        "/registration/finish",
        { credential: { id: `credential-${seed}!` } },
        bootstrap,
      ),
      400,
    );
    assertPasskeys(await credentialView(bootstrap), []);

    stage = "signed-registration";
    const registration = driver.create(options);
    secrets.push(registration.id);
    const registered = await http(
      "/registration/finish",
      { credential: registration },
      bootstrap,
    );
    const receipt: unknown = JSON.parse(await checkOutput(registered));
    assert.equal(registered.status, 200);
    assert.equal(registered.headers.getSetCookie().length, 0);
    assert.deepEqual(receipt, { state: "pending_proof" });

    stage = "rejected-proof";
    const proofOptions = requestOptions(
      (await json(await http("/proof/options", {}, bootstrap))).options,
      [registration.id],
    );
    secrets.push(proofOptions.challenge);
    await reject(
      await http(
        "/proof/finish",
        { credential: { response: { signature: `unsigned-${seed}!` } } },
        bootstrap,
      ),
      400,
    );
    assertPasskeys(await credentialView(bootstrap), ["pending"]);

    stage = "signed-proof";
    const active = await rememberSession(
      await http(
        "/proof/finish",
        { credential: driver.get(proofOptions) },
        bootstrap,
      ),
    );
    assert.notEqual(active.cookie, bootstrap.cookie);
    const activeOutput = await http("/session", undefined, active);
    assert.equal(activeOutput.status, 200);
    assert.deepEqual(JSON.parse(await checkOutput(activeOutput)), {
      authority: "credential",
    });
    assertPasskeys(await credentialView(active), ["active"]);

    stage = "rejected-session";
    await reject(await http("/session", undefined, bootstrap), 403);
    await reject(
      await http("/session", undefined, {
        cookie: `${sessionCookie}=${seed.padEnd(42, "a")}A`,
      }),
      403,
    );

    stage = "public-output";
    for (const route of ["/", "/setup", "/lab-client.mjs"]) {
      const page = await http(route);
      assert.equal(page.status, 200);
      assert.equal(page.headers.getSetCookie().length, 0);
      assert((await checkOutput(page)).length > 0);
    }
  } catch {
    noteFailure();
  }
  if (stop !== undefined) {
    stage = "server-stop";
    try {
      await stop();
    } catch {
      noteFailure();
    }
  }
  if (directory !== undefined) {
    stage = "lab-reset";
    try {
      assert.equal(lab("reset", directory, "--confirm"), "");
      assert(!existsSync(directory));
    } catch {
      noteFailure();
    }
  }
  stage = "log-output";
  try {
    // Join chunks before scanning. A marker can span reads from a pipe.
    for (const chunks of logs) scrubbed(chunks.join(""));
    checkServerLogs?.();
  } catch {
    noteFailure();
  }
  return failure === undefined ? 0 : stages.indexOf(failure) + 1;
}

function destinations(trace: string, directory: string, port: string) {
  const counts = {
    http: 0,
    database: 0,
    httpBinds: 0,
    databaseBinds: 0,
    dns: 0,
    nssMisses: 0,
    ioUringDenied: 0,
    unexpected: 0,
  };
  const unixAddress = (path: string) =>
    `{sa_family=AF_UNIX, sun_path="${path}"}`;
  const database = unixAddress(`${directory}/socket/.s.PGSQL.5432`);
  const absentNss = nssSockets.map(unixAddress);
  const pending = new Map<string, { name: string; args: string }>();
  for (const line of trace.split("\n")) {
    if (line === "" || /^\d+\s+(?:--- |\+\+\+ )/u.test(line)) continue;
    let name: string;
    let args: string;
    const start = /^(\d+)\s+(\w+)\((.*)/u.exec(line);
    const resumed = /^(\d+)\s+<\.\.\. (\w+) resumed>(.*)/u.exec(line);
    if (
      start?.[1] !== undefined &&
      start[2] !== undefined &&
      start[3] !== undefined
    ) {
      name = start[2];
      args = start[3];
      if (args.endsWith("<unfinished ...>")) {
        if (pending.has(start[1])) counts.unexpected++;
        pending.set(start[1], {
          name,
          args: args.slice(0, -"<unfinished ...>".length).trimEnd(),
        });
        continue;
      }
    } else if (resumed?.[1] !== undefined && resumed[3] !== undefined) {
      const previous = pending.get(resumed[1]);
      if (previous === undefined || previous.name !== resumed[2]) {
        counts.unexpected++;
        continue;
      }
      pending.delete(resumed[1]);
      name = previous.name;
      args = previous.args + resumed[3];
    } else {
      counts.unexpected++;
      continue;
    }
    if (name === "socket" || name === "socketpair") {
      if (!/^(?:AF_UNIX|AF_INET6?), /u.test(args)) counts.unexpected++;
      continue;
    }
    if (name === "sendto" && /, NULL, 0\)/u.test(args)) continue;
    if (
      name === "sendmsg" &&
      /^\d+, \{msg_name=NULL, msg_namelen=0,/u.test(args)
    )
      continue;
    if (
      name === "io_uring_setup" &&
      /= -1 ENOSYS\b.*\(INJECTED\)$/u.test(args)
    ) {
      counts.ioUringDenied++;
      continue;
    }
    const address =
      /\{sa_family=AF_INET, sin_port=htons\((\d+)\), sin_addr=inet_addr\("([^"\n]+)"\)\}/u.exec(
        args,
      );
    if (/\bsin6?_port=htons\(53\)/u.test(args)) counts.dns++;
    else if (name === "bind" && args.includes(database)) counts.databaseBinds++;
    else if (
      name === "bind" &&
      address?.[1] === "0" &&
      address[2] === "127.0.0.1"
    )
      counts.httpBinds++;
    else if (
      name === "connect" &&
      address?.[1] === port &&
      address[2] === "127.0.0.1"
    )
      counts.http++;
    else if (name === "connect" && args.includes(database)) counts.database++;
    else if (
      name === "connect" &&
      absentNss.some((socket) => args.includes(socket)) &&
      /= -1 ENOENT\b/u.test(args)
    )
      counts.nssMisses++;
    else counts.unexpected++;
  }
  counts.unexpected += pending.size;
  return counts;
}

function runTraced(fence: boolean) {
  for (const path of nssSockets) {
    try {
      // Do not let a known host NSS endpoint become a lab dependency.
      lstatSync(path);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        continue;
      throw error;
    }
    return { labPrivacy: "failed", firstFailure: "nss-socket-present" };
  }
  const scratch = mkdtempSync("/tmp/latchmap-lab-privacy-");
  try {
    privatePath(scratch, "directory");
    const controlDirectory = "/privacy-fence-control";
    if (fence) {
      privatePath(controlDirectory, "directory");
      verifyWriteBoundary(scratch, controlDirectory, env);
    }
    const tracePath = join(scratch, "network");
    writeFileSync(tracePath, "", { mode: 0o600 });
    const seed = randomBytes(12).toString("hex");
    const run = spawnSync(
      "strace",
      [
        "-f",
        "-qq",
        // Decode socket addresses, but capture no message bytes.
        "-s",
        "0",
        "-e",
        "trace=socket,socketpair,connect,bind,sendto,sendmsg,sendmmsg,io_uring_setup",
        // Force the normal fallback so network calls cannot bypass this trace.
        "-e",
        "inject=io_uring_setup:error=ENOSYS",
        "-o",
        tracePath,
        ...(fence ? writeBoundary(["/tmp", "/dev/shm"]) : []),
        process.execPath,
        fileURLToPath(import.meta.url),
        "--lane",
        scratch,
        seed,
      ],
      { env, encoding: "utf8", timeout: 90_000 },
    );
    const read = (name: string) => {
      const path = join(scratch, name);
      return existsSync(path) ? readFileSync(path, "utf8") : "";
    };
    const directory = read("directory");
    const trace = read("network");
    const network = destinations(trace, directory, read("port"));
    const removed = labPath.test(directory) && !existsSync(directory);
    const traceClean =
      !trace.includes(seed) && run.stdout === "" && run.stderr === "";
    const exit = run.status;
    const stage = exit === null || exit === 0 ? undefined : stages[exit - 1];
    const passed =
      exit === 0 &&
      traceClean &&
      removed &&
      network.http > 0 &&
      network.database > 0 &&
      network.httpBinds === 1 &&
      network.databaseBinds === 1 &&
      network.dns === 0 &&
      network.unexpected === 0;
    return {
      labPrivacy: passed ? "passed" : "failed",
      writeBoundary: fence
        ? passed
          ? "enforced"
          : "not-confirmed"
        : "not-run",
      ...(passed
        ? { rejected: 5, active: 1 }
        : {
            firstFailure:
              stage ??
              (run.error === undefined ? "capture-or-trace" : "tracer"),
          }),
      removed,
      network,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  const [mode, scratch, seed] = args;
  if (
    args.length === 3 &&
    mode === "--lane" &&
    scratch !== undefined &&
    seed !== undefined
  )
    process.exitCode = await runLane(scratch, seed);
  else {
    const fence = args.length === 1 && mode === "--write-boundary";
    assert(args.length === 0 || fence);
    const result = runTraced(fence);
    console.log(JSON.stringify(result));
    process.exitCode = result.labPrivacy === "passed" ? 0 : 1;
  }
} catch {
  process.stderr.write("Lab privacy check failed in the runner.\n");
  process.exitCode = 1;
}
