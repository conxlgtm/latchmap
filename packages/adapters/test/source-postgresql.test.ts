import { expect, test } from "vitest";
import { inspectPostgres } from "../src/source/postgresql.ts";
import { SourceScanLimit, type SourceScanInput } from "../src/source/scan.ts";

type Column = Extract<SourceScanInput["fields"][number], { kind: "column" }>;
const column = {
  kind: "column",
  table: "records",
  column: "payload",
  field: "fixture-value",
  operation: "persistence",
  representation: "signature",
  encoding: "base64url",
  unit: "characters",
} satisfies Column;

function inspect(
  text: string,
  fields: SourceScanInput["fields"] = [column],
  onMutation?: Parameters<typeof inspectPostgres>[1],
) {
  return inspectPostgres(
    {
      text,
      fields,
      language: "postgresql",
      jsx: false,
      patterns: ["postgres-column"],
    },
    onMutation,
  );
}

test("finds a character maximum and the type span", () => {
  const text = [
    "-- note",
    "CREATE TABLE App.Records (",
    "  payload CHARACTER /* width */ VARYING(128) NOT NULL,",
    "  raw bytea",
    ");",
  ].join("\r\n");
  expect(inspect(text, [{ ...column, schema: "app" }])).toEqual({
    observations: [
      {
        kind: "schema-limit",
        pattern: "postgres-column",
        field: "fixture-value",
        limit: 128,
        unit: "characters",
        constraint: "maximum",
        span: { startLine: 3, startColumn: 11, endLine: 3, endColumn: 45 },
      },
    ],
    gaps: [],
  });
});

test("matches quoted names exactly and decodes doubled quotes", () => {
  const text =
    'ALTER TABLE "App"."Records" ALTER COLUMN "a""b" SET DATA\nTYPE varchar(64)';
  expect(
    inspect(text, [
      { ...column, table: "Records", schema: "App", column: 'a"b' },
    ]),
  ).toEqual({
    observations: [
      {
        kind: "schema-limit",
        pattern: "postgres-column",
        field: "fixture-value",
        limit: 64,
        unit: "characters",
        constraint: "maximum",
        span: { startLine: 2, startColumn: 6, endLine: 2, endColumn: 17 },
      },
    ],
    gaps: [],
  });
  const result = inspect(text, [
    { ...column, table: "records", schema: "app", column: 'a"b' },
  ]);
  expect(result.observations).toEqual([]);
  expect(result.gaps).toMatchObject([
    { pattern: "postgres-column", reason: "unbound-field" },
  ]);
});

test("requires an explicit matching character selector", () => {
  for (const fields of [
    [],
    [{ ...column, unit: "bytes" }],
    [{ ...column, schema: "elsewhere" }],
    [{ ...column, column: "other" }],
    [{ ...column, kind: "identifier", name: "payload" }],
  ] satisfies SourceScanInput["fields"][]) {
    const result = inspect(
      "CREATE TABLE records (payload varchar(64));",
      fields,
    );
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([{ reason: "unbound-field" }]);
  }
});

test("ignores DDL in comments, literals, dollar blocks, and nested statements", () => {
  const text = String.raw`
-- CREATE TABLE records (payload varchar(1));
/* /* comment */ CREATE TABLE records (payload varchar(2)); */
SELECT 'embedded ''; ALTER TABLE records ALTER payload TYPE varchar(3);';
SELECT E'escaped \'; ALTER TABLE records ALTER payload TYPE varchar(4);';
SELECT $tag$ BEGIN EXECUTE $$CREATE TABLE records (payload varchar(5));$$; END $tag$;
CREATE RULE r AS ON INSERT TO other DO ALSO (SELECT 'irrelevant;'; SELECT 1);
CREATE TABLE records (unused text DEFAULT E'literal \';', payload varchar(6));`;
  const result = inspect(text);
  expect(result.observations).toMatchObject([{ limit: 6 }]);
  expect(result.gaps).toEqual([]);
});

test.each([
  "varchar",
  "character varying",
  "text",
  "bytea",
  "char(8)",
  "varchar(8)[]",
  '"varchar"(8)',
])("leaves %s uncovered instead of claiming a maximum", (type) => {
  const result = inspect(`CREATE TABLE records (payload ${type});`);
  expect(result.observations).toEqual([]);
  expect(result.gaps).toMatchObject([{ reason: "unsupported-syntax" }]);
});

test.each(["width", "2 * 8", "16.0", "1e2", "'16'", "-16", "+16"])(
  "does not coerce or evaluate width %s",
  (width) => {
    const result = inspect(
      `ALTER TABLE records ALTER payload TYPE varchar(${width});`,
    );
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([{ reason: "dynamic-value" }]);
  },
);

test.each(["0", "10485761", "9007199254740993"])(
  "rejects invalid PostgreSQL width %s",
  (width) => {
    const result = inspect(`CREATE TABLE records (payload varchar(${width}));`);
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([{ reason: "parse-error" }]);
  },
);

test.each([
  ["varchar(0)", "parse-error"],
  ["varchar(width)", "dynamic-value"],
  ["text(32)", "unsupported-syntax"],
] as const)(
  "withholds a mapped column when a sibling modifier is %s",
  (type, reason) => {
    const result = inspect(
      `CREATE TABLE records (payload varchar(64), unmapped ${type});`,
    );
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([{ reason }]);
  },
);

test.each([
  "ALTER TABLE records ALTER COLUMN payload SET DATA TYPE varchar(64);",
  "ALTER TABLE records ALTER payload TYPE text;",
  "ALTER FOREIGN TABLE records ALTER COLUMN payload TYPE varchar(128);",
  "ALTER TABLE records DROP COLUMN payload;",
  "ALTER TABLE records RENAME COLUMN payload TO old_payload;",
  "DROP TABLE other, records;",
])("does not choose a current width after %s", (later) => {
  const result = inspect(
    `CREATE TABLE records (payload varchar(64)); ${later}`,
  );
  expect(result.observations).toEqual([]);
  expect(result.gaps).toContainEqual(
    expect.objectContaining({ reason: "ambiguous-order" }),
  );
});

test.each([
  "ALTER TABLE IF EXISTS app.previous RENAME TO records;",
  "ALTER TABLE IF EXISTS previous.records SET SCHEMA app;",
  "DROP SCHEMA app CASCADE;",
  "DO $$ BEGIN NULL; END $$;",
])(
  "does not establish a destination width when the selected SQL includes %s",
  (statement) => {
    const result = inspect(
      `CREATE TABLE app.records (payload varchar(64)); ${statement}`,
      [{ ...column, schema: "app" }],
    );
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([
      { reason: "unsupported-syntax" },
      { reason: "ambiguous-order" },
    ]);
  },
);

test.each(["(metadata text)", "()"])(
  "treats CREATE TABLE %s as a change to every column in that table",
  (definition) => {
    const mutations: unknown[] = [];
    const fields = [
      { ...column, schema: "app" },
      { ...column, schema: "alt", field: "fixture-other-schema" },
    ];
    const result = inspect(
      `CREATE TABLE app.records (payload varchar(64));
       CREATE TABLE alt.records (payload varchar(16));
       CREATE TABLE app.records ${definition};`,
      fields,
      (relation, name) => {
        mutations.push([relation, name]);
      },
    );
    expect(mutations).toEqual([
      [{ schema: "app", table: "records" }, null],
      [{ schema: "alt", table: "records" }, null],
      [{ schema: "app", table: "records" }, null],
    ]);
    expect(result.observations).toMatchObject([
      { field: "fixture-other-schema", limit: 16 },
    ]);
    expect(result.gaps).toMatchObject([{ reason: "ambiguous-order" }]);
  },
);

test.each([
  [
    "CREATE TABLE catalog.app.records (payload varchar(32));",
    [["app", "records", null]],
  ],
  [
    "ALTER TABLE ONLY catalog.app.records ALTER payload TYPE varchar(32);",
    [["app", "records", "payload"]],
  ],
  [
    "DROP TABLE other, catalog.app.records;",
    [
      [undefined, "other", null],
      ["app", "records", null],
    ],
  ],
  [
    "ALTER TABLE IF EXISTS catalog.app.previous RENAME TO records;",
    [
      ["app", "previous", null],
      ["app", "records", null],
    ],
  ],
  [
    "ALTER TABLE IF EXISTS catalog.previous.records SET SCHEMA app;",
    [
      ["previous", "records", null],
      ["app", "records", null],
    ],
  ],
] as const)(
  "correlates database-qualified mutations with physical tables: %s",
  (statement, expected) => {
    const mutations: unknown[] = [];
    const scoped = inspect(
      statement,
      [{ ...column, schema: "app" }],
      (relation, name) => {
        mutations.push(relation && [relation.schema, relation.table, name]);
      },
    );
    expect(mutations).toEqual(expected);
    expect(scoped.observations).toEqual([]);
    expect(scoped.gaps).toMatchObject([{ reason: "unsupported-syntax" }]);

    const result = inspect(
      `CREATE TABLE app.records (payload varchar(64));
       CREATE TABLE alt.records (payload varchar(16));
       CREATE TABLE app.control (payload varchar(8));
       ${statement}`,
      [
        { ...column, schema: "app" },
        { ...column, schema: "alt", field: "fixture-other-schema" },
        {
          ...column,
          schema: "app",
          table: "control",
          field: "fixture-other-table",
        },
      ],
    );
    expect(result.observations).toMatchObject([
      { field: "fixture-other-schema", limit: 16 },
      { field: "fixture-other-table", limit: 8 },
    ]);
    expect(result.gaps).toMatchObject([
      { reason: "unsupported-syntax" },
      { reason: "ambiguous-order" },
    ]);
  },
);

test.each([
  ["DROP OWNED BY fixture_role;", "unsupported-syntax"],
  ["DROP TYPE app.fixture_type CASCADE;", "unsupported-syntax"],
  ["ALTER EXTENSION fixture_extension UPDATE;", "unsupported-syntax"],
  [
    "ALTER TABLE aux.parent ATTACH PARTITION app.records DEFAULT;",
    "unsupported-syntax",
  ],
  [
    "ALTER TABLE aux.parent DETACH PARTITION app.records;",
    "unsupported-syntax",
  ],
  ["DROP TABLE aux.parent CASCADE;", "unsupported-syntax"],
  ["ALTER TABLE aux.parent DROP COLUMN related CASCADE;", "unsupported-syntax"],
  [
    "ALTER TABLE IF EXISTS aux.parent ATTACH PARTITION app.records DEFAULT;",
    "unsupported-syntax",
  ],
  [
    "ALTER TABLE IF EXISTS aux.parent DETACH PARTITION app.records;",
    "unsupported-syntax",
  ],
  [
    "ALTER TABLE ONLY aux.parent DROP COLUMN related CASCADE;",
    "unsupported-syntax",
  ],
  [
    "ALTER FOREIGN TABLE aux.parent DROP COLUMN related CASCADE;",
    "unsupported-syntax",
  ],
  [
    "ALTER TABLE aux.parent ALTER total TYPE numeric(10), DROP COLUMN related CASCADE;",
    "unsupported-syntax",
  ],
  [
    "IMPORT FOREIGN SCHEMA source FROM SERVER fixture INTO app;",
    "unsupported-syntax",
  ],
  [
    "SELECT payload INTO TABLE app.records FROM imported;",
    "unsupported-syntax",
  ],
  [
    "WITH available AS (SELECT 1) SELECT * INTO TABLE app.records FROM available;",
    "unsupported-syntax",
  ],
  [
    "(SELECT payload INTO TABLE app.records FROM imported);",
    "unsupported-syntax",
  ],
  [
    "ALTER TABLE IF EXISTS app.parent * ALTER COLUMN payload TYPE text, ADD COLUMN note text;",
    "unsupported-syntax",
  ],
  ["DROP TABLE known, catalog.app.records.extra;", "parse-error"],
])(
  "withholds limits when selected DDL has unknown table scope: %s",
  (statement, reason) => {
    const mutations: unknown[] = [];
    const result = inspect(
      `CREATE TABLE app.records (payload varchar(64)); ${statement}`,
      [{ ...column, schema: "app" }],
      (relation, name) => {
        mutations.push([relation, name]);
      },
    );
    expect(mutations).toContainEqual([null, null]);
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([
      { reason },
      { reason: "ambiguous-order" },
    ]);
  },
);

test("a table or column named cascade is not a cascade clause", () => {
  const result = inspect(
    `CREATE TABLE app.cascade (payload varchar(64));
     CREATE TABLE app.records (payload varchar(16));
     ALTER TABLE app.records DROP COLUMN cascade;`,
    [
      { ...column, schema: "app" },
      { ...column, schema: "app", table: "cascade", field: "fixture-cascade" },
    ],
  );
  expect(result.observations).toMatchObject([
    { field: "fixture-value", limit: 16 },
    { field: "fixture-cascade", limit: 64 },
  ]);
  expect(result.gaps).toMatchObject([{ reason: "unsupported-syntax" }]);
});

test("does not use either width when one ALTER statement changes the same column twice", () => {
  const result = inspect(
    "ALTER TABLE records ALTER payload TYPE varchar(64), ALTER payload TYPE varchar(32);",
  );
  expect(result.observations).toEqual([]);
  expect(result.gaps).toMatchObject([{ reason: "ambiguous-order" }]);
});

test.each(["", "IF EXISTS "])(
  "a star-less ALTER %scan reach descendant columns",
  (prefix) => {
    const source =
      "CREATE TABLE app.records (payload varchar(64), metadata varchar(16));";
    const fields = [
      { ...column, schema: "app" },
      {
        ...column,
        schema: "app",
        column: "metadata",
        field: "fixture-metadata",
      },
    ];
    const recursive = inspect(
      `${source} ALTER TABLE ${prefix}aux.parent ALTER payload TYPE text;`,
      fields,
    );
    expect(recursive.observations).toMatchObject([
      { field: "fixture-metadata", limit: 16 },
    ]);
    expect(recursive.gaps.map(({ reason }) => reason)).toContain(
      "ambiguous-order",
    );
    const local = inspect(
      `${source} ALTER TABLE ${prefix}ONLY aux.parent ALTER payload TYPE text;`,
      fields,
    );
    expect(local.observations).toMatchObject([
      { field: "fixture-value", limit: 64 },
      { field: "fixture-metadata", limit: 16 },
    ]);
  },
);

test("tracks binding order without conflating distinct columns or explicit schemas", () => {
  const text = `
ALTER TABLE ONLY app.records ALTER payload TYPE varchar(64);
ALTER TABLE ONLY app.records ALTER metadata TYPE varchar(12);
ALTER TABLE ONLY alt.records ALTER payload TYPE varchar(8);`;
  const bindings = [
    { ...column, schema: "app" },
    { ...column, schema: "app", column: "metadata", field: "fixture-metadata" },
    { ...column, schema: "alt", field: "fixture-other" },
  ];
  const result = inspect(text, bindings);
  expect(result.observations).toMatchObject([
    { field: "fixture-value", limit: 64 },
    { field: "fixture-metadata", limit: 12 },
    { field: "fixture-other", limit: 8 },
  ]);
  expect(result.gaps).toEqual([]);
  const uncertain = inspect(
    `${text}\nALTER TABLE records ALTER payload TYPE text;`,
    bindings,
  );
  expect(uncertain.observations).toMatchObject([
    { field: "fixture-metadata", limit: 12 },
  ]);
  expect(uncertain.gaps).toMatchObject([
    { reason: "ambiguous-order" },
    { reason: "ambiguous-order" },
  ]);
});

test.each([
  "CREATE TABLE broken (x varchar(32),);",
  "CREATE TABLE broken (x varchar(32), x text);",
  "CREATE TABLE broken (x varchar(32) NOT);",
  "CREATE TABLE broken (x varchar(32) DEFAULT 'a' DEFAULT 'b');",
  "CREATE TABLE broken (x varchar(), y text);",
  "CREATE TABLE broken (x varchar(32) y text);",
  "CREATE TABLE broken (x varchar(32) PRIMARY KEY, y integer PRIMARY KEY);",
  "CREATE TABLE broken (x varchar(32) PRIMARY KEY PRIMARY KEY);",
])("discards the entire malformed statement %s", (broken) => {
  const result = inspect(
    `${broken}\nCREATE TABLE records (payload varchar(3));`,
    [{ ...column, table: "broken", column: "x" }, column],
  );
  expect(result.observations).toMatchObject([{ limit: 3 }]);
  expect(result.gaps).toMatchObject([{ reason: "parse-error" }]);
});

test("finds a width with one inline primary key", () => {
  const result = inspect(
    "CREATE TABLE records (payload varchar(32) PRIMARY KEY, metadata text);",
  );
  expect(result.observations).toMatchObject([{ limit: 32 }]);
  expect(result.gaps).toEqual([]);
});

test.each([
  "/* unclosed",
  "SELECT 'unclosed",
  "SELECT $tag$unclosed",
  'SELECT "unclosed',
  "SELECT (1]",
  "SELECT (1",
])(
  "refuses the whole file when boundaries cannot be verified: %s",
  (broken) => {
    const result = inspect(
      `CREATE TABLE records (payload varchar(8)); ${broken}`,
    );
    expect(result.observations).toEqual([]);
    expect(result.gaps).toMatchObject([{ reason: "parse-error" }]);
  },
);

test.each([
  "CREATE TABLE IF NOT EXISTS records (payload varchar(8));",
  "CREATE TABLE records AS SELECT 'literal' AS payload;",
  "COPY records FROM STDIN;\nCREATE TABLE records (payload varchar(8));\n\\.",
  "CREATE PROCEDURE p() LANGUAGE SQL BEGIN ATOMIC SELECT 1; CREATE TABLE records (payload varchar(8)); END;",
  String.raw`SELECT 'settings-dependent \'; CREATE TABLE records (payload varchar(8));`,
  String.raw`CREATE TABLE U&"records" (payload varchar(8));`,
  String.raw`\include generated.sql`,
])("does not extract evidence from unsupported input %s", (text) => {
  const result = inspect(text);
  expect(result.observations).toEqual([]);
  expect(result.gaps).toMatchObject([{ reason: "unsupported-syntax" }]);
});

test("throws instead of truncating results when a scan exceeds its budget", () => {
  for (const text of [
    `${"/*".repeat(129)}${"*/".repeat(129)}`,
    `SELECT ${"(".repeat(129)}1${")".repeat(129)};`,
    "SELECT 1;".repeat(50_001),
    "CREATE TABLE other (a varchar(1));".repeat(1025),
    " ".repeat(2 * 1024 * 1024 + 1),
  ]) {
    expect(() => inspect(text)).toThrow(SourceScanLimit);
  }
});
