import { readFileSync } from "node:fs";
import { join } from "node:path";

// Only test runners call this with a run they created and will reset.
export async function localController(directory: string) {
  const { Client } = await import("pg");
  const client = new Client({
    host: join(directory, "socket"),
    port: 5432,
    database: "latchmap_lab",
    user: "latchmap_admin",
    password: readFileSync(join(directory, "controller.secret"), "utf8").trim(),
    ssl: false,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
  });
  await client.connect();
  return client;
}
