import { expect, test } from "vitest";
import { inspectDoctorPostgres } from "../src/source/postgresql.ts";
import { DoctorDataStatement, SourceScanLimit } from "../src/source/scan.ts";

function inspect(text: string, onMutation?: () => void) {
  return inspectDoctorPostgres(
    { text, language: "postgresql", jsx: false, patterns: [], fields: [] },
    onMutation,
  );
}

function states(text: string) {
  return Object.fromEntries(inspect(text).map(({ id, state }) => [id, state]));
}

const partial = "account_ref text, occurred_at timestamptz, outcome text";
const linked = partial + ", credential_ref text";
const scoped =
  linked + ", user_verified boolean, rp_ref text, environment_ref text";

test("a credential declaration and weak markers say nothing about events", () => {
  expect(
    states(`CREATE TABLE passkey (
    id text PRIMARY KEY, "userId" text NOT NULL, "credentialID" text NOT NULL,
    counter bigint NOT NULL, last_used_at timestamptz, public_key bytea
  );`),
  ).toEqual({
    "credential-binding": "present",
    "weak-markers": "present",
    "algorithm-field": "not-seen",
  });
});

test("the event requires a credential reference alongside the account, time and outcome", () => {
  const query = `CREATE TABLE login_event (${partial}, user_verified bool, rp_id text, environment_id int);`;
  const result = inspect(query);
  expect(result.map(({ id }) => id)).toEqual([
    "event-link",
    "event-uv",
    "event-scope",
  ]);
  for (const fact of result)
    expect(fact).toMatchObject({
      state: "not-seen",
      reason: "missing-credential",
      span: {
        startLine: 1,
        startColumn: 1,
        endLine: 1,
        endColumn: query.length,
      },
    });
  expect(states(`CREATE TABLE login_event (${scoped});`)).toEqual({
    "event-link": "present",
    "event-uv": "present",
    "event-scope": "present",
  });
});

test("a row reference and binary credential storage have different scopes", () => {
  const source = `CREATE TABLE auth.Passkeys (
    "userId" uuid, credential_id bytea UNIQUE, algorithm_id int2,
    sign_count integer, PRIMARY KEY("userId", credential_id)
  );
  CREATE TABLE auth.webauthn_assertions (
    user_id uuid REFERENCES auth.people(id), passkey_id bigint,
    verified_at timestamp(3) WITH TIME ZONE, success boolean,
    "userVerified" bool NULL, rp_id character varying(50), environment_id uuid
  );`;
  const result = inspect(source);
  expect(result).toHaveLength(6);
  for (const fact of result) expect(fact.state).toBe("present");
  expect(result.find((f) => f.id === "event-link")?.reason).toBe(
    "event-row-reference",
  );
  expect(
    states(
      "create table passkey(account_id uuid, passkey_id uuid, cose_alg int)",
    )["credential-binding"],
  ).toBe("not-seen");
});

test("case, comments, defaults and literals cannot supply a field", () => {
  const query = `/* nested /* credential_id text */ value */
  CREATE TABLE Login_Events(
    ${partial}, "CredentialID" text, credentialID text, -- credential_id text
    note text DEFAULT $tag$ ); CREATE TABLE login_event (${scoped}); $tag$,
    extra text DEFAULT 'credential_id text'
  );`;
  expect(inspect(query)).toHaveLength(3);
  expect(inspect(query)[0]).toMatchObject({
    id: "event-link",
    state: "not-seen",
    reason: "missing-credential",
  });
  expect(inspect(`CREATE TABLE "Login_Event" (${scoped})`)).toHaveLength(6);
  for (const entry of inspect(`CREATE TABLE custom (${scoped})`))
    expect(entry).toMatchObject({
      state: "not-checked",
      reason: "unsupported-table",
      span: null,
    });
  expect(inspect("-- No declarations.")).toEqual([]);
});

test("the witness points to a column using one-based UTF-16 columns and an exclusive end", () => {
  const source = `CREATE TABLE login_event(\r\n/* 🔑 */ credential_ref text, ${partial});`;
  expect(inspect(source)[0]?.span).toEqual({
    startLine: 2,
    startColumn: 10,
    endLine: 2,
    endColumn: 29,
  });
});

test("separate receipts retain schema and quoted identity without table or column names", () => {
  const source = `CREATE TABLE "Private".login_event(${partial}, "sentinel" text);
    CREATE TABLE PRIVATE.login_event(${linked});
    CREATE TABLE "private".login_event(${partial});
    CREATE TABLE private.login_event( ${partial.toUpperCase()} );`;
  const result = inspect(source).filter((f) => f.id === "event-link");
  expect(result.map((f) => f.state)).toEqual([
    "not-seen",
    "present",
    "not-seen",
    "not-seen",
  ]);
  expect(result[0]?.relation).not.toBe(result[1]?.relation);
  expect(result[1]?.relation).toBe(result[2]?.relation);
  expect(result[1]?.definition).not.toBe(result[2]?.definition);
  expect(result[2]?.definition).toBe(result[3]?.definition);
  expect(JSON.stringify(result)).not.toMatch(/private|sentinel/i);
});

test("incomplete tables do not supply missing columns to one another", () => {
  const query = `CREATE TABLE login_event (${partial});
  CREATE TABLE passkey_authentication_events (credential_id text, user_verified boolean);
  CREATE TABLE auxiliary (${scoped});`;
  expect(
    inspect(query)
      .filter((f) => f.id === "event-link")
      .map((f) => f.reason),
  ).toEqual(["missing-credential", "missing-account"]);
});

test("unrelated columns and incompatible types affect only dependent checks", () => {
  expect(
    states(`CREATE TABLE webauthn_credentials(
    user_id bigint, credential_id bytea, cose_algorithm text, updated_at timestamp WITHOUT TIME ZONE);
  CREATE TABLE login_events(${linked}, uv_verified smallint, rp_ref text, environment_ref int)`),
  ).toEqual({
    "credential-binding": "present",
    "algorithm-field": "unknown",
    "weak-markers": "present",
    "event-link": "present",
    "event-uv": "unknown",
    "event-scope": "present",
  });
});

test.each([
  "account_id text[], credential_ref text, event_at timestamp, outcome text",
  "account_id int, credential_ref bool, event_at timestamp, outcome text",
  "account_id int, credential_ref text, event_at text, verified bool",
  "account_id int, credential_ref text, event_at timestamp, success text",
  'account_id int, credential_ref text, event_at timestamp, outcome "text"',
  "account_id int, credential_ref text, event_at timestamp, outcome custom.text",
])("rejects unsuitable candidate types in %s", (declaration) => {
  expect(inspect(`CREATE TABLE login_event (${declaration})`)[0]).toMatchObject(
    { state: "unknown", reason: "unsupported-column-type" },
  );
});

test.each([
  "ALTER TABLE login_event ADD COLUMN note text",
  "ALTER TABLE old_events RENAME TO login_event",
  "DROP TABLE IF EXISTS unrelated, login_event",
  `CREATE TABLE IF NOT EXISTS login_event (${linked})`,
  "CREATE TABLE login_event(LIKE old_events)",
  `CREATE TABLE login_event (${linked}) INHERITS (events)`,
  `CREATE TABLE login_event (${linked}, outcome text)`,
  `CREATE TABLE login_event (${linked}, note text generated always as (outcome) stored)`,
  `CREATE TABLE login_event (${linked}, PRIMARY KEY(missing))`,
  `CREATE TABLE login_event (${linked},)`,
])("scopes the ambiguity in %s", (sql) => {
  const result = inspect(
    "CREATE TABLE passkey (user_id text, credential_id text);" + sql,
  );
  expect(
    result.filter((f) => f.id === "credential-binding").map((f) => f.state),
  ).toEqual(["present"]);
  expect(
    result.filter((f) => f.id === "event-link").map((f) => f.state),
  ).toEqual(["unknown"]);
});

test.each([
  "DO $$ BEGIN NULL; END $$;",
  "EXECUTE unknown_plan",
  "CREATE TABLE login_event (",
  "/* unfinished",
  "CREATE TABLE login_event ( foo varchar(5]",
])("cannot certify a scope after %s", (sql) => {
  const result = inspect(sql);
  expect(result).toHaveLength(6);
  for (const { state, span } of result) {
    expect(state).toBe("unknown");
    if (span)
      expect(
        span.startLine < span.endLine || span.startColumn < span.endColumn,
      ).toBe(true);
  }
});

test.each([
  "COPY login_event FROM STDIN;\n'raw",
  String.raw`\copy login_event FROM STDIN`,
  "/* note */ INSERT INTO login_event VALUES ('raw",
  "DELETE FROM t",
  "UPDATE t SET x = 1",
  "MERGE INTO t",
  "TRUNCATE t",
  "VALUES ('raw')",
  "WITH events AS (SELECT 'raw') SELECT * FROM events",
  "(SELECT 'raw')",
  "CREATE TABLE t AS SELECT 'raw'",
  "CREATE TABLE t AS (SELECT 'raw')",
])("stops at a data statement in %s", (sql) => {
  expect(() => inspect(`CREATE TABLE login_events(${linked}); ${sql}`)).toThrow(
    DoctorDataStatement,
  );
});

test("counts statements even for unrelated tables and refuses to truncate any results", () => {
  let mutations = 0;
  inspect("CREATE TABLE other (x text);".repeat(1024), () => mutations++);
  expect(mutations).toBe(1024);
  expect(() => inspect("CREATE TABLE other (x text);".repeat(1025))).toThrow(
    SourceScanLimit,
  );
  expect(inspect("CREATE TABLE login_event ();".repeat(341))).toHaveLength(
    1023,
  );
  expect(() => inspect("CREATE TABLE login_event ();".repeat(342))).toThrow(
    SourceScanLimit,
  );
  expect(() => inspect(" ".repeat(2 * 1024 * 1024 + 1))).toThrow(
    SourceScanLimit,
  );
  expect(() => inspect("/*".repeat(129) + "*/".repeat(129))).toThrow(
    SourceScanLimit,
  );
  expect(() => inspect("begin;".repeat(100001))).toThrow(SourceScanLimit);
});

test("compatible aliases and column order don't imply a conflict", () => {
  const data =
    inspect(`CREATE TABLE login_event(account_id int, verified bool, event_at timestamptz, credential_ref varchar(32));
    CREATE TABLE login_event(verified boolean, event_at timestamp WITH TIME ZONE, account_id integer, credential_ref character varying(32));
    CREATE TABLE login_event(verified boolean, event_at timestamp, account_id int, credential_ref varchar(32));`);
  const links = data.filter((f) => f.id === "event-link");
  expect(links[0]?.definition).toBe(links[1]?.definition);
  expect(links[0]?.definition).not.toBe(links[2]?.definition);
});

test("same-name declarations with different primary keys have different shapes", () => {
  const keys =
    inspect(`CREATE TABLE passkey(user_id uuid, credential_id bytea, PRIMARY KEY(user_id));
    CREATE TABLE passkey(user_id uuid, credential_id bytea, PRIMARY KEY(credential_id));`);
  expect(keys[0]?.definition).not.toBe(keys[3]?.definition);
});

test("tracks each ALTER action even if it changes the same table", () => {
  const changes =
    "ALTER TABLE unrelated " +
    Array.from({ length: 1025 }, (_, i) => "ADD COLUMN col" + i + " int").join(
      ",",
    );
  expect(() => inspect(changes)).toThrow(SourceScanLimit);
});

test("an ordinary index or timestamp default doesn't change the table declaration", () => {
  const result = inspect(`CREATE TABLE login_event(
    user_id bigint, event_at timestamptz default now(), verified boolean, credential_id bytea);
    CREATE UNIQUE INDEX on_event ON login_event(credential_id, event_at);`);
  expect(
    result.filter((f) => f.id === "event-link").map((f) => f.state),
  ).toEqual(["present"]);
});

test("a new foreign target changes the declared shape even when the types match", () => {
  const links =
    inspect(`CREATE TABLE login_event(${partial}, passkey_id uuid REFERENCES app.passkey(id));
    CREATE TABLE login_event(${partial}, passkey_id uuid REFERENCES other.passkey(id));`);
  expect(links[0]?.definition).not.toBe(links[3]?.definition);
});

test("a primary key already implies a non-null column", () => {
  const keys =
    inspect(`CREATE TABLE passkey(user_id uuid, credential_id bytea PRIMARY KEY);
    CREATE TABLE passkey(user_id uuid, credential_id bytea NOT NULL, PRIMARY KEY(credential_id));`);
  expect(keys[0]?.definition).toBe(keys[3]?.definition);
});

test("inputs at the byte, token and nesting limits remain inspectable", () => {
  for (const distance of [0, 1]) {
    expect(inspect(" ".repeat(2 * 1024 * 1024 - distance))).toEqual([]);
    expect(inspect("begin;".repeat(100000 - distance))).toEqual([]);
    const depth = 128 - distance;
    expect(inspect("/*".repeat(depth) + "*/".repeat(depth))).toEqual([]);
    expect(
      inspect(
        "CREATE INDEX ix ON other " +
          "(".repeat(depth) +
          "col" +
          ")".repeat(depth),
      ),
    ).toEqual([]);
  }
  expect(() => inspect("(".repeat(129) + ")".repeat(129))).toThrow(
    SourceScanLimit,
  );
});

test("an unfinished timestamp clause cannot leave the declaration fully checked", () => {
  const result = inspect(
    `CREATE TABLE login_event(${linked}, extra timestamp WITH TIME)`,
  );
  expect(result[0]).toMatchObject({ state: "unknown", reason: "parse-error" });
});

test("counts UTF-8 bytes for multibyte comments at the file limit", () => {
  const atLimit = "--" + "é".repeat(1024 * 1024 - 1);
  expect(inspect(atLimit)).toEqual([]);
  expect(() => inspect(atLimit + "!")).toThrow(SourceScanLimit);
});

test.each([
  "CREAT TABLE login_event (anything text)",
  "bad syntax",
  "BEGIN ALTER TABLE login_event",
])(
  "an unrecognized statement next to a valid declaration cannot pass a gate: %s",
  (extra) => {
    const sql = `CREATE TABLE login_event (${linked}); ${extra};`;
    expect(
      inspect(sql)
        .filter((row) => row.id === "event-link")
        .map((row) => row.state),
    ).toEqual(["present", "unknown"]);
  },
);

test("simple transaction delimiters do not change a declaration", () => {
  expect(
    inspect(`BEGIN; CREATE TABLE login_event (${linked}); COMMIT;`),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "event-link", state: "present" }),
    ]),
  );
  expect(inspect("BEGIN; COMMIT;")).toEqual([]);
});

test.each([
  "CREATE RULE r AS ON INSERT TO toy DO ALSO INSERT INTO other VALUES (1);",
  "CREATE OR REPLACE RULE r AS ON UPDATE TO toy DO ALSO (INSERT INTO other VALUES ('",
])("rejects rule actions before inspecting a data payload in %s", (rule) => {
  expect(() => inspect(`CREATE TABLE login_event(${linked}); ` + rule)).toThrow(
    DoctorDataStatement,
  );
});

test("a change to just the UV flag leaves the other fields inspectable", () => {
  const ddl = `CREATE TABLE login_event (${scoped}); ALTER TABLE ONLY login_event DROP COLUMN user_verified;`;
  expect(states(ddl)).toEqual({
    "event-link": "present",
    "event-uv": "unknown",
    "event-scope": "present",
  });
  expect(
    states(
      ddl.replace(
        "DROP COLUMN user_verified",
        "RENAME COLUMN user_verified TO environment_ref",
      ),
    ),
  ).toEqual({
    "event-link": "present",
    "event-uv": "unknown",
    "event-scope": "unknown",
  });
});
