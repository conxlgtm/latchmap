import { createHash, randomBytes } from "node:crypto";

export const authorityLifetime = {
  challenge: 120_000,
  bootstrap: 300_000,
  stepUp: 300_000,
  idle: 900_000,
  absolute: 3_600_000,
} as const;

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 36 &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(
      value,
    )
  );
}

export function isToken(value: unknown): value is string {
  // A 32-byte encoding has two zero padding bits in its last character.
  return (
    typeof value === "string" &&
    value.length === 43 &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u.test(value)
  );
}

export function tokenDigest(value: string): Buffer {
  return createHash("sha256").update(value, "ascii").digest();
}
