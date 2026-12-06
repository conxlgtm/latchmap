import { expect, test } from "vitest";
import { readCsvRecords } from "../src/csv-records.ts";

const header =
  "id,claim,subject,source,scope,at,expiresAt,outcome,confidence,rationale,artifactDigest,class,subtype,account";
const rationale = '=SYNTHETIC("é")\r\nkeep this text';
const fields = [
  "e-01",
  "register",
  "key-01",
  "lab",
  "{}",
  "2027-01-01T01:00:00Z",
  "",
  "positive",
  "high",
  rationale,
  "",
  "imported-account-fact",
  "",
  "0007",
];
const row = fields.map((field) => `"${field.replaceAll('"', '""')}"`).join(",");
const file = Buffer.from(`\ufeff${header}\r\n${row}\r\n`);
const maxBytes = Buffer.byteLength(row) + 2;
const signal = new AbortController().signal;

async function parse(
  parts: Iterable<Uint8Array>,
  limit = maxBytes,
  cancellation = signal,
) {
  const records: { cells: readonly string[]; record: number }[] = [];
  await readCsvRecords(
    parts,
    "evidence",
    limit,
    cancellation,
    (cells, record) => {
      records.push({ cells, record });
    },
  );
  return records;
}

test("preserves quoted Unicode, escaped quotes and CRLF at every split", async () => {
  for (let offset = 1; offset < file.length; offset++) {
    expect(
      await parse([file.subarray(0, offset), file.subarray(offset)]),
    ).toEqual([{ cells: fields, record: 2 }]);
  }
  expect(await parse(Array.from(file, (byte) => Uint8Array.of(byte)))).toEqual([
    { cells: fields, record: 2 },
  ]);
});

test("counts quoted bytes and the delimiter rather than the decoded cell lengths", async () => {
  await expect(parse([file], maxBytes - 1)).rejects.toMatchObject({
    code: "CSV_RECORD_LIMIT",
    path: "/tables/evidence/records/2",
  });
  expect(
    await parse([file.subarray(0, file.length - 2)], maxBytes - 2),
  ).toEqual([{ cells: fields, record: 2 }]);
  await expect(
    parse([Buffer.from(`\ufeff${header}\r\n`)], Buffer.byteLength(header) + 4),
  ).rejects.toMatchObject({
    code: "CSV_RECORD_LIMIT",
    path: "/tables/evidence/records/1",
  });
});

test.each([
  ["unclosed quote", ',"tail'],
  ["invalid closing quote", ',"a"b'],
  ["extra cell", ",unexpected"],
  ["standalone CR", "\r"],
] as const)(
  "rejects a later malformed record with %s",
  async (_case, suffix) => {
    const last = Buffer.from(row + suffix);
    await expect(parse([file, last], 240)).rejects.toMatchObject({
      code: "INVALID_CSV",
      path: "/tables/evidence/records/3",
    });
  },
);

test("allows one leading UTF-8 BOM but refuses UTF-16 and invalid UTF-8", async () => {
  const utf16 = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(header, "utf16le"),
  ]);
  await expect(parse([utf16], 1024)).rejects.toMatchObject({
    code: "INVALID_UNICODE",
    path: "/tables/evidence/records/1",
  });
  const bad = Buffer.concat([
    file,
    Buffer.from('"'),
    Buffer.from([0xff]),
    Buffer.from(row.slice(1)),
  ]);
  await expect(parse([bad], 1024)).rejects.toMatchObject({
    code: "INVALID_UNICODE",
    path: "/tables/evidence/records/3/id",
  });
});

test("stops before decoding when interrupted", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    parse([file], maxBytes, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});
