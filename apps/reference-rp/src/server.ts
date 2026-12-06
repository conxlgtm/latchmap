import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  type AuthorityEndpoints,
  type AuthorityFactory,
  handleAuthorityHttp,
} from "./authority-http.ts";
import { bindAddress, LabFault, labOrigin, rpId } from "./lab-boundary.ts";
import { labClient, labPage, labPageCsp, labSetupPage } from "./lab-page.ts";

const proxyHeader =
  /^(?:forwarded|x-forwarded)(?:-|$)|^(?:via|x-real-ip|x-original-host|x-original-url|x-rewrite-url|x-host|x-http-host-override|proxy-connection)$/u;
const text = "text/plain; charset=utf-8";
const ok = Buffer.from("OK\n");
const unavailable = Buffer.from("Service unavailable\n");
const badRequest = Buffer.from("Bad request\n");
const forbidden = Buffer.from("Forbidden\n");
const notFound = Buffer.from("Not found\n");
const methodNotAllowed = Buffer.from("Method not allowed\n");
const expectationFailed = Buffer.from("Expectation failed\n");

function send(
  response: ServerResponse,
  head: boolean,
  status: number,
  body: Buffer,
  contentType = text,
): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Connection", "close");
  response.setHeader("Content-Security-Policy", labPageCsp);
  if (status !== 204) {
    response.setHeader("Content-Type", contentType);
    response.setHeader("Content-Length", body.length);
  }
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.statusCode = status;
  response.end(head ? undefined : body);
}

export async function startLabHttp({
  port,
  authority: createAuthority,
  verifyDatabase,
}: {
  readonly port: number;
  // The factory receives the configured listener origin, never a request header.
  readonly authority: AuthorityFactory;
  readonly verifyDatabase: () => Promise<void>;
}): Promise<{ readonly origin: string; close(): Promise<void> }> {
  await verifyDatabase();

  const html = Buffer.from(labPage);
  const setup = Buffer.from(labSetupPage);
  const server = createServer(
    {
      maxHeaderSize: 8 * 1024,
      headersTimeout: 3_000,
      requestTimeout: 5_000,
      connectionsCheckingInterval: 1_000,
      requireHostHeader: false,
    },
    (request, response) => {
      const head = request.method === "HEAD";
      let headers: IncomingMessage["headersDistinct"];
      try {
        headers = request.headersDistinct;
      } catch {
        send(response, head, 400, badRequest);
        return;
      }

      if (
        headers.host?.length !== 1 ||
        headers.host[0] !== host ||
        Object.keys(headers).some((name) => proxyHeader.test(name))
      ) {
        send(response, head, 400, badRequest);
        return;
      }
      const requestOrigin = headers.origin;
      const site = headers["sec-fetch-site"];
      if (
        (requestOrigin !== undefined &&
          (requestOrigin.length !== 1 || requestOrigin[0] !== origin)) ||
        (site !== undefined &&
          (site.length !== 1 ||
            (site[0] !== "none" && site[0] !== "same-origin")))
      ) {
        send(response, head, 403, forbidden);
        return;
      }
      if (
        handleAuthorityHttp(request, response, headers, origin, authority, send)
      )
        return;
      if (!head && request.method !== "GET") {
        response.setHeader("Allow", "GET, HEAD");
        send(response, false, 405, methodNotAllowed);
        return;
      }
      const length = headers["content-length"];
      if (
        headers["transfer-encoding"] !== undefined ||
        (length !== undefined && (length.length !== 1 || length[0] !== "0"))
      ) {
        send(response, head, 400, badRequest);
        return;
      }

      if (request.url === "/") {
        send(response, head, 200, html, "text/html; charset=utf-8");
      } else if (request.url === "/setup") {
        send(response, head, 200, setup, "text/html; charset=utf-8");
      } else if (request.url === "/lab-client.mjs") {
        send(
          response,
          head,
          200,
          labClient,
          "application/javascript; charset=utf-8",
        );
      } else if (request.url === "/healthz") {
        void Promise.resolve()
          .then(verifyDatabase)
          .then(
            () => {
              if (!response.destroyed) send(response, head, 200, ok);
            },
            () => {
              if (!response.destroyed) send(response, head, 503, unavailable);
            },
          )
          .catch(() => {
            response.destroy();
          });
      } else {
        send(response, head, 404, notFound);
      }
    },
  );

  // Check all headers within the byte limit for duplicates.
  server.maxHeadersCount = 0;
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 1;
  server.timeout = 5_000;
  server.on("connection", (socket) => {
    if (socket.remoteAddress !== bindAddress) socket.destroy();
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("upgrade", (_request, socket) => socket.destroy());
  const rejectExpectation = (
    request: IncomingMessage,
    response: ServerResponse,
  ): void => {
    send(response, request.method === "HEAD", 417, expectationFailed);
  };
  server.on("checkContinue", rejectExpectation);
  server.on("checkExpectation", rejectExpectation);

  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  try {
    server.listen(port, bindAddress, listening.resolve);
    await listening.promise;
  } catch {
    throw new LabFault("LAB_HTTP_LISTEN", 3);
  } finally {
    server.off("error", listening.reject);
  }
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new LabFault("LAB_HTTP_LISTEN", 3);
  const origin = labOrigin(address.port);
  const host = `${rpId}:${address.port}`;
  let authority: AuthorityEndpoints;
  try {
    authority = createAuthority(origin);
  } catch (error) {
    server.close();
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    origin,
    close() {
      if (closing !== undefined) return closing;
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      closing = promise;
      server.close((error) => {
        if (error) reject(new LabFault("LAB_HTTP_CLOSE", 3));
        else resolve();
      });
      return closing;
    },
  };
}
