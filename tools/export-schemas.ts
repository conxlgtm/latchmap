import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { format } from "prettier";
import {
  contracts,
  exportSchema,
} from "../packages/adapters/src/contracts/schemas.ts";
import { csvColumns } from "../packages/adapters/src/contracts/inventory-csv.ts";

const mode = process.argv[2];
if (process.argv.length !== 3 || (mode !== "--write" && mode !== "--check")) {
  throw new Error("Usage: export-schemas.ts --write|--check");
}
const directory = resolve(import.meta.dirname, "../schemas/v1");
if (mode === "--write") mkdirSync(directory, { recursive: true });
const expected = new Set<string>();
async function publish(file: string, value: unknown) {
  const path = join(directory, file);
  const content = await format(JSON.stringify(value), {
    parser: "json",
  });
  if (mode === "--write") writeFileSync(path, content);
  else if (readFileSync(path, "utf8") !== content)
    throw new Error(`Stale contract: ${file}. Run pnpm schemas:write.`);
}
for (const name of Object.keys(contracts) as (keyof typeof contracts)[]) {
  const file = `${name}.schema.json`;
  expected.add(file);
  await publish(file, exportSchema(name));
}
await publish("inventory-csv.layout.json", {
  kind: "inventory-csv-layout",
  schemaVersion: "1.0",
  tables: csvColumns,
});
if (
  readdirSync(directory).some(
    (name) => name.endsWith(".schema.json") && !expected.has(name),
  )
) {
  throw new Error(
    "Unexpected schema in schemas/v1. Remove it or register its decoder.",
  );
}
console.log(
  `${expected.size} draft 2020-12 schemas ${mode === "--write" ? "written" : "checked"}.`,
);
