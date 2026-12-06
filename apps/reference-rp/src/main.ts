import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultPort,
  LabFault,
  requireLabEnvironment,
} from "./lab-boundary.ts";

const help = `Usage: pnpm --silent lab COMMAND

  init                           Create and start a disposable local database.
  start-db DIR                   Restart the named local database.
  inspect DIR                    Check the named run and its database marker.
  migrate DIR                    Upgrade the named running database if needed.
  bootstrap DIR                  Write one private first-enrollment code for a new synthetic account.
  distrust-es256 DIR --confirm    Apply the irreversible synthetic ES256 incident.
  reconcile-incident DIR          Reapply this run's trusted incident after a restore.
  serve DIR [--port PORT]        Serve the lab at http://localhost:${defaultPort} by default.
  stop-db DIR                    Stop the named local database.
  reset DIR --confirm            Remove the named disposable run.

Use the directory returned by init. The HTTP process listens on loopback only.
Press Ctrl-C to stop serve. Use stop-db to stop its separate database.
Use only synthetic data and a disposable browser profile.
Use --port 0 to let the OS select a free local port.
`;

type Command =
  | { readonly kind: "init" | "help" }
  | {
      readonly kind:
        | "start-db"
        | "inspect"
        | "migrate"
        | "bootstrap"
        | "stop-db"
        | "reset"
        | "distrust-es256"
        | "reconcile-incident";
      readonly directory: string;
    }
  | {
      readonly kind: "serve";
      readonly directory: string;
      readonly port: number;
    };

function argumentsFor(args: readonly string[]): Command {
  const [command, directory, flag, value] = args;
  if (args.length === 1 && command === "--help") return { kind: "help" };
  if (args.length === 1 && command === "init") return { kind: command };
  if (directory === undefined || directory.startsWith("-"))
    throw new LabFault("LAB_INVALID_ARGUMENTS");
  if (
    args.length === 2 &&
    (command === "start-db" ||
      command === "inspect" ||
      command === "migrate" ||
      command === "bootstrap" ||
      command === "reconcile-incident" ||
      command === "stop-db")
  )
    return { kind: command, directory };
  if (command === "distrust-es256") {
    if (args.length !== 3 || flag !== "--confirm")
      throw new LabFault("LAB_CONFIRM_DISTRUST");
    return { kind: command, directory };
  }
  if (command === "reset") {
    if (args.length !== 3 || flag !== "--confirm")
      throw new LabFault("LAB_CONFIRM_RESET");
    return { kind: command, directory };
  }
  if (command === "serve") {
    if (args.length === 2)
      return { kind: command, directory, port: defaultPort };
    if (args.length === 4 && flag === "--port" && value !== undefined) {
      if (value === "0") return { kind: command, directory, port: 0 };
      if (/^[1-9]\d{3,4}$/u.test(value)) {
        const port = Number(value);
        if (port >= 1024 && port <= 65535)
          return { kind: command, directory, port };
      }
      throw new LabFault("LAB_INVALID_PORT");
    }
  }
  throw new LabFault("LAB_INVALID_ARGUMENTS");
}

async function serve(directory: string, port: number) {
  const { labStorage, openLabDatabase } = await import("./database.ts");
  const { labAuthority } = await import("./lab-authority.ts");
  const { startLabHttp } = await import("./server.ts");
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const database = await openLabDatabase(directory);
    try {
      if (stop.signal.aborted) return;
      const access = await labStorage(directory);
      const server = await startLabHttp({
        port,
        verifyDatabase: () => database.verify(),
        authority: (origin) => labAuthority(access, origin, () => new Date()),
      });
      try {
        if (stop.signal.aborted) return;
        process.stdout.write(`${server.origin}\n`);
        await new Promise<void>((resolve) =>
          stop.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
      } finally {
        await server.close();
      }
    } finally {
      await database.close();
    }
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

async function main() {
  const command = argumentsFor(process.argv.slice(2));
  if (command.kind === "help") {
    process.stdout.write(help);
    return;
  }
  requireLabEnvironment(process.env);
  if (command.kind === "serve") {
    await serve(command.directory, command.port);
    return;
  }
  const database = await import("./database.ts");
  switch (command.kind) {
    case "init":
      process.stdout.write(`${await database.createLab()}\n`);
      break;
    case "start-db":
      await database.startLab(command.directory);
      break;
    case "inspect":
      process.stdout.write(
        `${JSON.stringify(await database.inspectLab(command.directory))}\n`,
      );
      break;
    case "migrate":
      await database.migrateLab(command.directory);
      break;
    case "bootstrap": {
      const { issueBootstrapGrant } = await import("./bootstrap-grant.ts");
      const code = await issueBootstrapGrant(
        await database.labStorage(command.directory),
        () => new Date(),
      );
      const path = join(command.directory, `bootstrap-${randomUUID()}.code`);
      try {
        await writeFile(path, `${code}\n`, { mode: 0o600, flag: "wx" });
      } catch {
        throw new LabFault("LAB_BOOTSTRAP_CODE_NOT_WRITTEN", 3);
      }
      process.stdout.write(`${path}\n`);
      break;
    }
    case "distrust-es256":
      await database.activateLabIncident(command.directory, () => new Date());
      process.stdout.write('{"state":"es256_distrusted"}\n');
      break;
    case "reconcile-incident":
      await database.reconcileLabIncident(command.directory, () => new Date());
      process.stdout.write('{"state":"incident_reconciled"}\n');
      break;
    case "stop-db":
      await database.stopLab(command.directory);
      break;
    case "reset":
      await database.resetLab(command.directory);
      break;
  }
}

try {
  await main();
} catch (error) {
  const code = error instanceof LabFault ? error.code : "LAB_EXECUTION_FAILED";
  process.stderr.write(`${JSON.stringify({ kind: "lab-diagnostic", code })}\n`);
  process.exitCode = error instanceof LabFault ? error.exitCode : 3;
}
