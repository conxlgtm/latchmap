import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionDelivery } from "./authority-sessions.ts";
import { authorityLifetime, isToken } from "./authority-token.ts";
import type { labAuthority } from "./lab-authority.ts";
import { readAssertion, readRegistration } from "./webauthn.ts";

export type AuthorityEndpoints = ReturnType<typeof labAuthority>;

export type AuthorityFactory = (origin: string) => AuthorityEndpoints;

type SendResponse = (
  response: ServerResponse,
  head: boolean,
  status: number,
  body: Buffer,
  contentType?: string,
) => void;

type Headers = IncomingMessage["headersDistinct"];
const maxBodySize = 4 * 1024;
const maxFinishSize = 24 * 1024;
const json = "application/json; charset=utf-8";
const jsonMediaType =
  /^application\/json(?:[ \t]*;[ \t]*charset=(?:utf-8|"utf-8"))?$/iu;
const emptyJson = /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/u;
const explicitConsent =
  /^[ \t\r\n]*\{[ \t\r\n]*"consent"[ \t\r\n]*:[ \t\r\n]*true[ \t\r\n]*\}[ \t\r\n]*$/u;
// Match one member before parsing so JSON.parse cannot hide duplicate keys.
const singleMember =
  /^[ \t\r\n]*\{[ \t\r\n]*("(?:[^"\\]|\\.)*")[ \t\r\n]*:[ \t\r\n]*("(?:[^"\\]|\\.)*")[ \t\r\n]*\}[ \t\r\n]*$/u;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const sessionCookie = "__Host-latchmap_session";
const csrfCookie = "__Host-latchmap_csrf";
const loginCookie = "__Host-latchmap_login";
const cookieAttributes = "Path=/; Secure; SameSite=Strict";
const empty = Buffer.alloc(0);
const decisionErrors = {
  denied: 403,
  limited: 429,
  "already-issued": 409,
  unavailable: 503,
  unconfirmed: 503,
} as const;
const singletonHeaders = [
  "content-length",
  "content-type",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-fetch-user",
  "x-latchmap-csrf",
];

function readCookie(
  cookies: string[] | undefined,
  cookieName: string,
): string | null | undefined {
  let token: string | undefined;
  for (const raw of cookies ?? []) {
    if (raw.includes(",")) return null;
    for (const pair of raw.split(";")) {
      const cookie = pair.replace(/^[ \t]+|[ \t]+$/gu, "");
      const equals = cookie.indexOf("=");
      const name = equals < 0 ? cookie : cookie.slice(0, equals);
      if (name.replace(/[ \t]+$/u, "") !== cookieName) continue;
      const value = cookie.slice(equals + 1);
      if (token !== undefined || name !== cookieName || !isToken(value))
        return null;
      token = value;
    }
  }
  return token;
}

async function readBody(
  request: IncomingMessage,
  length: number,
): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > length) return undefined;
      chunks.push(chunk);
    }
    if (!request.complete || size !== length) return undefined;
    return utf8.decode(
      chunks.length > 1 ? Buffer.concat(chunks, size) : chunks[0],
    );
  } catch {
    return undefined;
  }
}

function bootstrapCode(body: string): string | undefined {
  const match = singleMember.exec(body);
  const keyJson = match?.[1];
  const codeJson = match?.[2];
  if (keyJson === undefined || codeJson === undefined) return undefined;
  try {
    const key: unknown = JSON.parse(keyJson);
    const code: unknown = JSON.parse(codeJson);
    return key === "code" && isToken(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

function member(body: string, key: string): unknown {
  try {
    const value: unknown = JSON.parse(body);
    if (
      typeof value === "object" &&
      value !== null &&
      Object.keys(value).length === 1 &&
      Object.hasOwn(value, key)
    ) {
      const entry: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
      return entry;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function cookie(
  name: string,
  value: string,
  age: number,
  httpOnly: boolean,
): string {
  return `${name}=${value}; ${cookieAttributes}; Max-Age=${age}${httpOnly ? "; HttpOnly" : ""}`;
}

const readPaths = new Set(["/credentials", "/session"]);
const finishPaths = new Set([
  "/authentication/finish",
  "/registration/finish",
  "/proof/finish",
]);
const postPaths = new Set([
  ...finishPaths,
  "/authentication/options",
  "/authentication/cancel",
  "/registration/options",
  "/registration/cancel",
  "/proof/options",
  "/proof/cancel",
  "/bootstrap/redeem",
  "/logout",
]);

export function handleAuthorityHttp(
  request: IncomingMessage,
  response: ServerResponse,
  headers: Headers,
  origin: string,
  authority: AuthorityEndpoints,
  send: SendResponse,
): boolean {
  const path = request.url;
  if (path === undefined || (!readPaths.has(path) && !postPaths.has(path)))
    return false;

  const head = request.method === "HEAD";
  const reply = (status: number, body: object): void => {
    if (!response.destroyed)
      send(response, head, status, Buffer.from(JSON.stringify(body)), json);
  };
  const fail = (status: number, error: string): void =>
    reply(status, { error });
  const statusRoute = readPaths.has(path);
  if (
    statusRoute ? !head && request.method !== "GET" : request.method !== "POST"
  ) {
    response.setHeader("Allow", statusRoute ? "GET, HEAD" : "POST");
    fail(405, "method_not_allowed");
    return true;
  }
  if (!statusRoute && headers.origin?.[0] !== origin) {
    fail(403, "forbidden");
    return true;
  }
  if (
    singletonHeaders.some((name) => (headers[name]?.length ?? 0) > 1) ||
    headers["transfer-encoding"] !== undefined ||
    headers["content-encoding"] !== undefined ||
    headers["x-http-method-override"] !== undefined ||
    headers["x-http-method"] !== undefined ||
    headers["x-method-override"] !== undefined
  ) {
    fail(400, "bad_request");
    return true;
  }
  const token = readCookie(headers.cookie, sessionCookie);
  if (token === null) {
    fail(400, "bad_request");
    return true;
  }
  const clear = (): void => {
    response.setHeader("Set-Cookie", [
      cookie(sessionCookie, "", 0, true),
      cookie(csrfCookie, "", 0, false),
    ]);
  };
  const deliver = (
    result: SessionDelivery | { readonly kind: "limited" },
  ): void => {
    if (result.kind !== "granted")
      return fail(decisionErrors[result.kind], result.kind);
    if (response.destroyed) return;
    response.setHeader("Set-Cookie", [
      cookie(sessionCookie, result.token, result.maxAge, true),
      cookie(csrfCookie, result.csrf, result.maxAge, false),
    ]);
    reply(200, { csrf: result.csrf, maxAge: result.maxAge });
  };

  const run = async (): Promise<void> => {
    const length = headers["content-length"]?.[0];
    if (statusRoute) {
      if (length !== undefined && length !== "0")
        return fail(400, "bad_request");
      if (token === undefined) return fail(403, "denied");
      const result =
        path === "/session"
          ? await authority.status(token)
          : await authority.credentials(token);
      if (result.kind === "active") reply(200, { authority: result.authority });
      else if (result.kind === "credentials") reply(200, result.view);
      else fail(decisionErrors[result.kind], result.kind);
      return;
    }

    const mediaType = headers["content-type"]?.[0];
    if (mediaType === undefined || !jsonMediaType.test(mediaType))
      return fail(415, "unsupported_media_type");
    if (length === undefined || !/^[1-9][0-9]*$/u.test(length))
      return fail(400, "bad_request");
    const size = Number(length);
    if (size > (finishPaths.has(path) ? maxFinishSize : maxBodySize))
      return fail(413, "body_too_large");

    const body = await readBody(request, size);
    if (response.destroyed) return;
    if (body === undefined) return fail(400, "bad_request");
    if (path === "/bootstrap/redeem") {
      if (token !== undefined) return fail(403, "denied");
      const code = bootstrapCode(body);
      if (code === undefined) return fail(400, "bad_request");
      return deliver(await authority.redeem(code));
    }

    const csrf = headers["x-latchmap-csrf"]?.[0];
    if (path.startsWith("/authentication/")) {
      if (path === "/authentication/options") {
        if (!emptyJson.test(body)) return fail(400, "bad_request");
        if (token !== undefined) {
          const status = await authority.status(token);
          if (status.kind !== "denied") {
            const error = status.kind === "active" ? "denied" : status.kind;
            return fail(decisionErrors[error], error);
          }
        }
        const result = await authority.loginOptions();
        if (result.kind !== "login_options")
          return fail(decisionErrors[result.kind], result.kind);
        if (response.destroyed) return;
        response.setHeader(
          "Set-Cookie",
          cookie(
            loginCookie,
            result.token,
            authorityLifetime.challenge / 1000,
            true,
          ),
        );
        return reply(200, { options: result.options });
      }
      const intent = readCookie(headers.cookie, loginCookie);
      if (intent === null) return fail(400, "bad_request");
      if (intent === undefined || !isToken(csrf)) return fail(403, "denied");
      if (path === "/authentication/cancel") {
        if (!emptyJson.test(body)) return fail(400, "bad_request");
        const result = await authority.cancelLogin(intent, csrf);
        if (result.kind !== "done")
          return fail(decisionErrors[result.kind], result.kind);
        return send(response, false, 204, empty);
      }
      const input = readAssertion(member(body, "credential"));
      if (input === undefined) return fail(400, "bad_request");
      if (input.nonce !== csrf) return fail(403, "denied");
      if (token !== undefined) {
        const status = await authority.status(token);
        if (status.kind !== "denied") {
          const error = status.kind === "active" ? "denied" : status.kind;
          return fail(decisionErrors[error], error);
        }
      }
      return deliver(await authority.loginFinish(intent, input));
    }

    if (token === undefined || !isToken(csrf)) return fail(403, "denied");
    switch (path) {
      case "/logout": {
        if (!emptyJson.test(body)) return fail(400, "bad_request");
        const result = await authority.logout(token, csrf);
        if (result.kind !== "done")
          return fail(decisionErrors[result.kind], result.kind);
        if (response.destroyed) return;
        clear();
        return send(response, false, 204, empty);
      }
      case "/registration/options":
      case "/proof/options": {
        const registering = path === "/registration/options";
        if (!(registering ? explicitConsent : emptyJson).test(body))
          return fail(400, "bad_request");
        const result = registering
          ? await authority.registrationOptions(token, csrf)
          : await authority.proofOptions(token, csrf);
        return result.kind === "options"
          ? reply(200, { options: result.options })
          : fail(decisionErrors[result.kind], result.kind);
      }
      case "/registration/finish": {
        const input = readRegistration(member(body, "credential"));
        if (input === undefined) return fail(400, "bad_request");
        const result = await authority.registrationFinish(token, csrf, input);
        return result.kind === "pending_proof"
          ? reply(200, { state: result.kind })
          : fail(decisionErrors[result.kind], result.kind);
      }
      case "/proof/finish": {
        const input = readAssertion(member(body, "credential"));
        return input === undefined
          ? fail(400, "bad_request")
          : deliver(await authority.proofFinish(token, csrf, input));
      }
      case "/registration/cancel":
      case "/proof/cancel": {
        const nonce = member(body, "challenge");
        if (!isToken(nonce)) return fail(400, "bad_request");
        const result = await authority.cancelEnrollment(
          token,
          csrf,
          path === "/proof/cancel" ? "proof" : "registration",
          nonce,
        );
        if (result.kind !== "done")
          return fail(decisionErrors[result.kind], result.kind);
        return send(response, false, 204, empty);
      }
    }
  };
  void run().catch(() => {
    if (response.headersSent) response.destroy();
    else {
      response.removeHeader("Set-Cookie");
      fail(503, "unconfirmed");
    }
  });
  return true;
}
