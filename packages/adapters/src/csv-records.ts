import { addAbortSignal } from "node:stream";
import { finished } from "node:stream/promises";
import { CsvError, parse } from "csv-parse";
import { ContractError, InventoryLimitError } from "./contracts/error.ts";
import { csvColumns, csvRowPath } from "./contracts/inventory-csv.ts";
import type { InventoryTable } from "./contracts/inventory-rows.ts";
import { jsonUtf8 } from "./contracts/json-kind.ts";

// csv-parse looks ahead at most a quote and a CRLF in this dialect.
const lookahead = 3;

async function* withoutBom(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  onBom: () => void,
) {
  const prefix = new Uint8Array(3);
  let pending = 0;
  for await (const chunk of chunks) {
    if (pending === 3) {
      yield chunk;
      continue;
    }
    const take = Math.min(chunk.length, 3 - pending);
    prefix.set(chunk.subarray(0, take), pending);
    pending += take;
    if (pending === 3) {
      if (prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf)
        onBom();
      else yield prefix;
      if (take < chunk.length) yield chunk.subarray(take);
    }
  }
  if (pending > 0 && pending < 3) yield prefix.subarray(0, pending);
}

export async function readCsvRecords(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  table: InventoryTable,
  maxRecordBytes: number,
  signal: AbortSignal,
  consume: (cells: readonly string[], record: number) => void,
): Promise<void> {
  const columns = csvColumns[table];
  const utf8 = jsonUtf8();
  let record = 0;
  let end = 0;
  let written = 0;
  const nextPath = () => csvRowPath(table, record + 1);
  const rowLimit = () =>
    new InventoryLimitError("CSV_RECORD_LIMIT", nextPath());
  const badShape = () =>
    new ContractError(
      record === 0 ? "INVALID_CSV_HEADER" : "INVALID_CSV",
      nextPath(),
    );

  const parser = addAbortSignal(
    signal,
    parse({
      // Detect UTF-8 ourselves. The parser's BOM option also accepts UTF-16.
      encoding: null,
      record_delimiter: ["\r\n", "\n"],
      max_record_size: maxRecordBytes,
      cast(value: unknown, context) {
        const column = columns[context.index];
        if (column === undefined) throw badShape();
        const path = record === 0 ? nextPath() : `${nextPath()}/${column.name}`;
        if (!Buffer.isBuffer(value))
          throw new Error("CSV parser did not return bytes");
        let text: string;
        try {
          text = utf8.decode(value);
        } catch {
          throw new ContractError("INVALID_UNICODE", path);
        }
        if (text.includes("\ufeff"))
          throw new ContractError("INVALID_UNICODE", path);
        if (text.includes("\0") || (!context.quoting && text.includes("\r")))
          throw new ContractError("INVALID_CSV", path);
        return text;
      },
      on_record(cells, context) {
        if (context.bytes - end > maxRecordBytes) throw rowLimit();
        end = context.bytes;
        if (cells.length !== columns.length) throw badShape();
        if (record === 0) {
          if (columns.some(({ name }, index) => cells[index] !== name))
            throw badShape();
          record = 1;
        } else consume(cells, ++record);
        // No parsed records are queued in the stream.
        return null;
      },
    }),
  );
  const settled = finished(parser, { readable: false, cleanup: true }).then(
    () => ({ kind: "complete" }) as const,
    (error: unknown) => ({ kind: "failed", error }) as const,
  );
  try {
    for await (const chunk of withoutBom(chunks, () => {
      end = -3;
    })) {
      for (let offset = 0; offset < chunk.length;) {
        signal.throwIfAborted();
        // Count the raw record, including structural bytes omitted by the parser limit.
        const remaining = maxRecordBytes + lookahead - (written - end);
        if (remaining <= 0) throw rowLimit();
        const stop = Math.min(chunk.length, offset + remaining);
        const part = chunk.subarray(offset, stop);
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        parser.write(part, (error) => (error ? reject(error) : resolve()));
        await promise;
        written += part.length;
        offset = stop;
      }
    }
    parser.end();
    const result = await settled;
    if (result.kind === "failed") throw result.error;
    if (record === 0) throw badShape();
    if (end !== written) throw new ContractError("INVALID_CSV", nextPath());
  } catch (error) {
    if (error instanceof CsvError) {
      if (error.code === "CSV_MAX_RECORD_SIZE") throw rowLimit();
      throw badShape();
    }
    throw error;
  } finally {
    parser.destroy();
    await settled;
  }
}
