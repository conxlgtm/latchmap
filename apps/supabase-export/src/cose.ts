import {
  incompatibleCapabilityKey,
  knownKeyRules,
} from "@latchmap/core/capabilities";
import { decode } from "cbor2";

export const maxKeyBytes = 4096;

const notApplicable = { state: "not-applicable" } as const;
const unreadable = {
  algorithm: "unreadable-key",
  alg: null,
  keyType: null,
  curve: null,
} as const;

export class CoseContradiction extends Error {}

function wireInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= -2147483648 &&
    value <= 2147483647
  );
}

const curves = new Map([
  [1, { name: "P-256", bytes: 32 }],
  [2, { name: "P-384", bytes: 48 }],
  [3, { name: "P-521", bytes: 66 }],
  [8, { name: "secp256k1", bytes: 32 }],
]);

export function mapCose(bytes: Uint8Array) {
  if (bytes.length === 0 || bytes.length > maxKeyBytes) return unreadable;
  let value: unknown;
  try {
    value = decode(bytes, {
      preferMap: true,
      ignoreGlobalTags: true,
      rejectDuplicateKeys: true,
      rejectFloats: true,
      rejectStreaming: true,
      requirePreferred: true,
      maxDepth: 4,
    });
  } catch {
    return unreadable;
  }
  if (!(value instanceof Map)) return unreadable;
  const key: ReadonlyMap<unknown, unknown> = value;
  for (const label of key.keys()) {
    if (typeof label !== "string" && !wireInteger(label)) return unreadable;
  }
  const alg = key.get(3);
  const keyType = key.get(1);
  if (!wireInteger(alg)) return unreadable;
  if (!Object.hasOwn(knownKeyRules, alg)) {
    if (
      !(wireInteger(keyType) && keyType !== 0) &&
      !(typeof keyType === "string" && keyType.length > 0)
    )
      return unreadable;
    return {
      algorithm: "unrecognized-algorithm",
      alg,
      keyType: null,
      curve: null,
    } as const;
  }

  const algorithm = "mapped" as const;
  const first = key.get(-1);
  const second = key.get(-2);
  switch (alg) {
    case -7:
    case -9: {
      const curve = typeof first === "number" ? curves.get(first) : undefined;
      const y = key.get(-3);
      if (
        keyType !== 2 ||
        typeof first !== "number" ||
        curve === undefined ||
        incompatibleCapabilityKey(alg, { type: "EC2", curve: curve.name }) ||
        !(second instanceof Uint8Array) ||
        second.length !== curve.bytes ||
        !(
          typeof y === "boolean" ||
          (y instanceof Uint8Array && y.length === curve.bytes)
        ) ||
        key.has(-4)
      )
        throw new CoseContradiction();
      return { algorithm, alg, keyType, curve: first };
    }
    case -257: {
      if (
        keyType !== 3 ||
        !(first instanceof Uint8Array) ||
        !(second instanceof Uint8Array) ||
        second.length > 4 ||
        !second[0] ||
        !first[0] ||
        (first.at(-1) ?? 0) % 2 !== 1
      )
        throw new CoseContradiction();
      for (let label = -3; label >= -12; label--) {
        if (key.has(label)) throw new CoseContradiction();
      }
      const modulusBits = first.length * 8 - (Math.clz32(first[0]) - 24);
      const exponent = second.reduce((sum, byte) => sum * 256 + byte, 0);
      if (
        exponent < 3 ||
        exponent % 2 !== 1 ||
        incompatibleCapabilityKey(alg, { type: "RSA", modulusBits, exponent })
      )
        throw new CoseContradiction();
      return { algorithm, alg, keyType, curve: notApplicable };
    }
    case -48:
      if (
        keyType !== 7 ||
        !(first instanceof Uint8Array) ||
        first.length !== 1312 ||
        key.has(-2)
      )
        throw new CoseContradiction();
      return { algorithm, alg, keyType, curve: notApplicable };
    default:
      throw new CoseContradiction();
  }
}
