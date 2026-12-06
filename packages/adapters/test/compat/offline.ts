import assert from "node:assert/strict";
import { mkdtempDisposableSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { z } from "zod";
import zodPackage from "zod/package.json" with { type: "json" };
import { openScopedIdIndex } from "../../src/scoped-id-index.ts";

const example = z.strictObject({
  scope: z.enum(["first", "second"]),
  id: z.string().min(1),
});

function checkSchema() {
  const start = performance.now();
  const schema = z.toJSONSchema(example, {
    target: "draft-2020-12",
    io: "input",
  });
  const schemaExportMs = performance.now() - start;
  assert.partialDeepStrictEqual(schema, {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      scope: { type: "string", enum: ["first", "second"] },
      id: { type: "string", minLength: 1 },
    },
    required: ["scope", "id"],
    additionalProperties: false,
  });
  const valid = { scope: "first", id: "a" };
  assert.ok(example.safeParse(valid).success);
  for (const invalid of [
    { scope: "first" },
    { ...valid, extra: true },
    { ...valid, scope: "third" },
    { ...valid, id: "" },
    { ...valid, id: 1 },
  ]) {
    assert.equal(example.safeParse(invalid).success, false);
  }
  return schemaExportMs;
}

function* recordBytes(scope: string, id: string) {
  const bytes = Buffer.from(`${JSON.stringify({ scope, id })}\r\n`);
  // Split the two-byte character so a decoder that resets per chunk fails.
  const split = bytes.indexOf("é") + 1;
  yield bytes.subarray(0, split);
  yield bytes.subarray(split);
}

function* fixture() {
  for (let i = 0; i < 128; i++) yield* recordBytes("first", `clé-${i}`);
  yield* recordBytes("second", "clé-0");
  yield* recordBytes("first", "clé-0");
}

async function checkIndex() {
  using parent = mkdtempDisposableSync(join(tmpdir(), "latchmap-offline-"));
  const index = openScopedIdIndex(parent.path);
  let records = 0;
  let duplicates = 0;
  let distinct: number;
  let streamMs: number;
  try {
    const [child] = readdirSync(parent.path);
    assert.ok(child);
    if (process.platform !== "win32") {
      assert.equal(statSync(join(parent.path, child)).mode & 0o077, 0);
    }
    const start = performance.now();
    using lines = createInterface({
      input: Readable.from(fixture(), { objectMode: false, highWaterMark: 1 }),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      const raw: unknown = JSON.parse(line);
      const { scope, id } = example.parse(raw);
      records++;
      if (index.insert(scope, id) === "duplicate") {
        assert.ok(records === 130 && scope === "first" && id === "clé-0");
        duplicates++;
      }
    }
    streamMs = performance.now() - start;
    assert.equal(records, 130);
    assert.equal(duplicates, 1);
    assert.throws(() => index.insert("first", ""), /CHECK constraint failed/);
    const first = index.count("first");
    const second = index.count("second");
    assert.equal(first, 128);
    assert.equal(second, 1);
    assert.equal(index.insert("second", "clé-0"), "duplicate");
    distinct = first + second;
  } finally {
    index.close();
  }
  assert.throws(() => index.count("first"), { code: "ERR_INVALID_STATE" });
  assert.deepEqual(readdirSync(parent.path), []);
  return { records, distinct, duplicates, streamMs };
}

assert.equal(process.version, "v26.14.0");
assert.equal(zodPackage.version, "4.6.7");
assert.ok(process.versions.sqlite);
const schemaExportMs = checkSchema();
const result = await checkIndex();
console.log(
  JSON.stringify({
    basis: "Generated UTF-8 NDJSON, two scopes, one local SQLite file",
    node: process.versions.node,
    sqlite: process.versions.sqlite,
    zod: zodPackage.version,
    ...result,
    schemaExportMs,
  }),
);
