import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthorityStorageFailure } from "./authority-scope.ts";
import { isToken } from "./authority-token.ts";

export interface AuthorityEndpoints {
  redeem(code: string): Promise<
    | {
        kind: "granted";
        token: string;
        csrf: string;
        maxAge: number;
      }
    | { kind: "denied" | "limited" }
    | AuthorityStorageFailure
  >;
  status(
    token: string,
  ): Promise<
    | { kind: "active"; authority: "bootstrap" | "credential" }
    | { kind: "denied" }
    | AuthorityStorageFailure
  >;
  logout(
    token: string,
    csrf: string,
  ): Promise<{ kind: "done" | "denied" | "limited" } | AuthorityStorageFailure>;
}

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
const json = "application/json; charset=utf-8";
const jsonMediaType =
  /^application\/json(?:[ \t]*;[ \t]*charset=(?:utf-8|"utf-8"))?$/iu;
const emptyJson = /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/u;
// Match one member before parsing so JSON.parse cannot hide duplicate keys.
const singleMember =
  /^[ \t\r\n]*\{[ \t\r\n]*("(?:[^"\\]|\\.)*")[ \t\r\n]*:[ \t\r\n]*("(?:[^"\\]|\\.)*")[ \t\r\n]*\}[ \t\r\n]*$/u;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const sessionCookie = "__Host-latchmap_session";
const cookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Strict";
const empty = Buffer.alloc(0);
const decisionErrors = {
  denied: 403,
  limited: 429,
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

function sessionToken(
  cookies: string[] | undefined,
): string | null | undefined {
  let token: string | undefined;
  for (const raw of cookies ?? []) {
    if (raw.includes(",")) return null;
    for (const pair of raw.split(";")) {
      const cookie = pair.replace(/^[ \t]+|[ \t]+$/gu, "");
      const equals = cookie.indexOf("=");
      const name = equals < 0 ? cookie : cookie.slice(0, equals);
      if (name.replace(/[ \t]+$/u, "") !== sessionCookie) continue;
      const value = cookie.slice(equals + 1);
      if (token !== undefined || name !== sessionCookie || !isToken(value))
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

export function handleAuthorityHttp(
  request: IncomingMessage,
  response: ServerResponse,
  headers: Headers,
  origin: string,
  authority: AuthorityEndpoints,
  send: SendResponse,
): boolean {
  const path = request.url;
  if (path !== "/session" && path !== "/bootstrap/redeem" && path !== "/logout")
    return false;

  const head = request.method === "HEAD";
  const reply = (status: number, body: object): void => {
    if (!response.destroyed)
      send(response, head, status, Buffer.from(JSON.stringify(body)), json);
  };
  const fail = (status: number, error: string): void =>
    reply(status, { error });
  const statusRoute = path === "/session";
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
  const token = sessionToken(headers.cookie);
  if (token === null) {
    fail(400, "bad_request");
    return true;
  }

  const run = async (): Promise<void> => {
    const length = headers["content-length"]?.[0];
    if (statusRoute) {
      if (length !== undefined && length !== "0")
        return fail(400, "bad_request");
      if (token === undefined) return fail(403, "denied");
      const result = await authority.status(token);
      if (result.kind === "active") reply(200, { authority: result.authority });
      else fail(decisionErrors[result.kind], result.kind);
      return;
    }

    const mediaType = headers["content-type"]?.[0];
    if (mediaType === undefined || !jsonMediaType.test(mediaType))
      return fail(415, "unsupported_media_type");
    if (length === undefined || !/^[1-9][0-9]*$/u.test(length))
      return fail(400, "bad_request");
    const size = Number(length);
    if (size > maxBodySize) return fail(413, "body_too_large");

    const body = await readBody(request, size);
    if (response.destroyed) return;
    if (body === undefined) return fail(400, "bad_request");
    if (path === "/bootstrap/redeem") {
      if (token !== undefined) return fail(403, "denied");
      const code = bootstrapCode(body);
      if (code === undefined) return fail(400, "bad_request");
      const result = await authority.redeem(code);
      if (result.kind !== "granted")
        return fail(decisionErrors[result.kind], result.kind);
      if (response.destroyed) return;
      response.setHeader(
        "Set-Cookie",
        `${sessionCookie}=${result.token}; ${cookieAttributes}; Max-Age=${result.maxAge}`,
      );
      reply(200, { csrf: result.csrf, maxAge: result.maxAge });
      return;
    }

    if (!emptyJson.test(body)) return fail(400, "bad_request");
    const csrf = headers["x-latchmap-csrf"]?.[0];
    if (token === undefined || !isToken(csrf)) return fail(403, "denied");
    const result = await authority.logout(token, csrf);
    if (result.kind !== "done")
      return fail(decisionErrors[result.kind], result.kind);
    if (response.destroyed) return;
    response.setHeader(
      "Set-Cookie",
      `${sessionCookie}=; ${cookieAttributes}; Max-Age=0`,
    );
    send(response, false, 204, empty);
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
