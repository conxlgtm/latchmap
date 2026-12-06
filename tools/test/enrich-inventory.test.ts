import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { supabaseExample } from "../../examples/supabase-example.ts";

function setup(
  root: string,
  candidate: ReturnType<typeof supabaseExample>,
  stored = supabaseExample("export-only"),
) {
  const original = join(root, "original.json");
  const next = join(root, "candidate.json");
  const out = join(root, "validated.json");
  const base = JSON.stringify(stored);
  writeFileSync(original, base, { mode: 0o600 });
  writeFileSync(next, JSON.stringify(candidate), { mode: 0o600 });
  return { original, next, out, base };
}

function enrich(original: string, candidate: string, out: string) {
  return spawnSync(
    process.execPath,
    ["tools/enrich-inventory.ts", original, candidate, out],
    {
      encoding: "utf8",
      timeout: 5000,
    },
  );
}

test.each([
  ["assert", "APasskeyNotOnFile", "A", "unknown-evidence-subject"],
  ["assert", "B-recovery", "B", "unknown-evidence-subject"],
  ["verify-method", "B-source-1", "B", "unknown-evidence-subject"],
  ["verify-method", "B-recovery", "A", "unknown-evidence-subject"],
  ["assert", "A-target", undefined, "unscoped-added-evidence"],
] as const)(
  "rejects an unbound %s record for %s before publication",
  (claim, subject, account, code) => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-enrich-"));
    const candidate = supabaseExample();
    const assertion = candidate.evidence.find((row) => row.claim === "assert");
    assert(assertion);
    candidate.evidence.push({
      ...assertion,
      id: "extra-proof",
      claim,
      subject,
      account,
    });
    const { original, next, out, base } = setup(dir.path, candidate);
    const result = enrich(original, next, out);
    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(result.stderr).toContain(code);
    expect(result.stderr).not.toContain(subject);
    expect(existsSync(out)).toBe(false);
    expect(readFileSync(original, "utf8")).toBe(base);
  },
);

test("publishes scoped enrichment to a new private file with the original storage evidence intact", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-enrich-"));
  const candidate = supabaseExample();
  const { original, next, out, base } = setup(dir.path, candidate);
  expect(enrich(original, next, out)).toMatchObject({
    status: 0,
    stderr: "",
    stdout: "",
  });
  expect(readFileSync(out, "utf8")).toBe(readFileSync(next, "utf8"));
  expect(statSync(out).mode & 0o777).toBe(0o600);
  expect(readFileSync(original, "utf8")).toBe(base);
});

test("rejects a new assertion with the wrong algorithm even if no row cites it", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-enrich-"));
  const candidate = supabaseExample();
  const assertion = candidate.evidence.find(
    (row) => row.claim === "assert" && row.scope.alg === -7,
  );
  assert(assertion);
  candidate.evidence.push({
    ...assertion,
    id: "unlinked-wrong-algorithm",
    scope: { ...assertion.scope, alg: -257 },
  });
  const { original, next, out, base } = setup(dir.path, candidate);
  const result = enrich(original, next, out);
  expect(result).toMatchObject({ status: 2, stdout: "" });
  expect(result.stderr).toContain("credential-evidence-scope-mismatch");
  expect(existsSync(out)).toBe(false);
  expect(readFileSync(original, "utf8")).toBe(base);
});

test("enrichment cannot remove an existing alternative or recovery method", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "latchmap-enrich-"));
  const original = supabaseExample();
  const candidate = supabaseExample();
  candidate.methods = candidate.methods.filter(
    ({ method }) => method !== "G-direct",
  );
  const paths = setup(dir.path, candidate, original);
  const result = enrich(paths.original, paths.next, paths.out);
  expect(result).toMatchObject({ status: 2, stdout: "" });
  expect(result.stderr).toContain("original-method-changed");
  expect(existsSync(paths.out)).toBe(false);
});
