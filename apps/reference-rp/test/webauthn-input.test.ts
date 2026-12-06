import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { readAssertion } from "../src/webauthn.ts";

const seed = "webauthn-wire-36-v1";

function token(index: number): string {
  return createHash("sha256").update(`${seed}:${index}`).digest("base64url");
}

it("preserves canonical assertion bytes and rejects ambiguous aliases", () => {
  // Exercise every credential length and all base64url tail shapes with inert input.
  const data = Buffer.alloc(37);
  data[32] = 5;
  const signature = Buffer.from([0]).toString("base64url");
  for (let size = 1; size <= 1023; size++) {
    const credential = Buffer.alloc(size);
    for (let i = 0; i < size; i++) credential[i] = (size * 11 + i * 97) % 256;
    const id = credential.toString("base64url");
    const handle =
      size % 2 === 0 ? null : Buffer.alloc((size % 64) + 1, size % 256);
    const nonce = token(size);
    const value = {
      id,
      rawId: id,
      type: "public-key",
      response: {
        clientDataJSON: Buffer.from(
          JSON.stringify({
            type: "webauthn.get",
            origin: "http://localhost:36739",
            challenge: nonce,
          }),
        ).toString("base64url"),
        authenticatorData: data.toString("base64url"),
        signature,
        userHandle: handle?.toString("base64url"),
      },
    };
    const reading = readAssertion(value);
    const caseLabel = `${seed}, credential bytes: ${size}`;
    expect(reading?.nonce, caseLabel).toBe(nonce);
    expect(reading?.credentialId, caseLabel).toEqual(credential);
    expect(reading?.userHandle, caseLabel).toEqual(handle);
    const padded = `${id}=`;
    expect(
      readAssertion({ ...value, id: padded, rawId: padded }),
      caseLabel,
    ).toBeUndefined();
  }
});
