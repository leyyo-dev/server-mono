import type { SqlParams } from '@leyyo/sql';

/** What differs between the databases for the table `leyyo_signed_link_uses`. */
export interface LinkDialect {
  /** The statement with the database's placeholders (`{n}` for the n-th value, from 1). */
  readonly render: (sql: string, values: readonly unknown[]) => { sql: string; params: SqlParams };
  /**
   * The insert of a mark (`{1}` the id, `{2}` the end in epoch milliseconds). `ignoresTaken`: it
   * skips a taken id and says so by touching no row; else the database refuses the duplicate key.
   */
  readonly insert: string;
  readonly ignoresTaken: boolean;
  /** The statements that create the table and its index when they are missing. */
  readonly ddl: readonly string[];
}

const MARKER = /\{(\d+)\}/g;
const TABLE = 'leyyo_signed_link_uses';
const INDEX = 'ix_leyyo_signed_link_uses_expires';
const COLUMNS = 'link_id, expires_at';
const VALUES = '({1}, {2})';

/** The values of the markers in the order they stand, for `?` placeholders. */
const inOrder = (sql: string, values: readonly unknown[]): unknown[] =>
  [...sql.matchAll(MARKER)].map((m) => values[Number(m[1]) - 1]);

/** Named parameters `{prefix}p1`, ... given as an object. */
const named =
  (prefix: string) =>
  (sql: string, values: readonly unknown[]): { sql: string; params: SqlParams } => ({
    sql: sql.replace(MARKER, `${prefix}p$1`),
    params: Object.fromEntries(values.map((v, index) => [`p${String(index + 1)}`, v])),
  });

/** `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`, in the types given. */
const ifNotExists = (id: string, int: string): string[] => [
  `CREATE TABLE IF NOT EXISTS ${TABLE} (link_id ${id} NOT NULL PRIMARY KEY, expires_at ${int} NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ${INDEX} ON ${TABLE} (expires_at)`,
];

/** PostgreSQL and the databases that speak it (CockroachDB, YugabyteDB). */
const postgres: LinkDialect = {
  /**
   *
   */
  render: (sql, values) => ({ sql: sql.replace(MARKER, '$$$1'), params: [...values] }),
  insert: `INSERT INTO ${TABLE} (${COLUMNS}) VALUES ${VALUES} ON CONFLICT (link_id) DO NOTHING`,
  ignoresTaken: true,
  ddl: ifNotExists('TEXT', 'BIGINT'),
};

const sqlite: LinkDialect = {
  /**
   *
   */
  render: (sql, values) => ({ sql: sql.replace(MARKER, '?$1'), params: [...values] }),
  insert: `INSERT OR IGNORE INTO ${TABLE} (${COLUMNS}) VALUES ${VALUES}`,
  ignoresTaken: true,
  ddl: ifNotExists('TEXT', 'INTEGER'),
};

/** MySQL and TiDB: `?` placeholders, a value per place; the index inside the table. */
const mysql: LinkDialect = {
  /**
   *
   */
  render: (sql, values) => ({ sql: sql.replace(MARKER, '?'), params: inOrder(sql, values) }),
  insert: `INSERT IGNORE INTO ${TABLE} (${COLUMNS}) VALUES ${VALUES}`,
  ignoresTaken: true,
  ddl: [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (link_id VARCHAR(64) NOT NULL PRIMARY KEY, ` +
      `expires_at BIGINT NOT NULL, INDEX ${INDEX} (expires_at))`,
  ],
};

/** SQL Server: an array binds `@p0`, `@p1`, ...; a taken id is refused as a duplicate key. */
const mssql: LinkDialect = {
  /**
   *
   */
  render: (sql, values) => ({
    sql: sql.replace(MARKER, (_, n: string) => `@p${String(Number(n) - 1)}`),
    params: [...values],
  }),
  insert: `INSERT INTO ${TABLE} (${COLUMNS}) VALUES ${VALUES}`,
  ignoresTaken: false,
  ddl: [
    `IF OBJECT_ID(N'${TABLE}', N'U') IS NULL CREATE TABLE ${TABLE} ` +
      '(link_id NVARCHAR(64) NOT NULL PRIMARY KEY, expires_at BIGINT NOT NULL)',
    `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'${INDEX}') CREATE INDEX ${INDEX} ON ${TABLE} (expires_at)`,
  ],
};

/** Oracle Database 23ai: named binds `:p1`, ...; a taken id is refused as a duplicate key. */
const oracle: LinkDialect = {
  render: named(':'),
  insert: `INSERT INTO ${TABLE} (${COLUMNS}) VALUES ${VALUES}`,
  ignoresTaken: false,
  ddl: ifNotExists('VARCHAR2(64)', 'NUMBER(19)'),
};

/** Spanner (GoogleSQL): named parameters `@p1`, ...; the primary key after the columns. */
const spanner: LinkDialect = {
  render: named('@'),
  insert: `INSERT OR IGNORE INTO ${TABLE} (${COLUMNS}) VALUES ${VALUES}`,
  ignoresTaken: true,
  ddl: [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (link_id STRING(64) NOT NULL, expires_at INT64 NOT NULL) PRIMARY KEY (link_id)`,
    `CREATE INDEX IF NOT EXISTS ${INDEX} ON ${TABLE} (expires_at)`,
  ],
};

/** The dialects by the `tech` of a connection. */
export const DIALECTS: Readonly<Record<string, LinkDialect>> = {
  postgres,
  cockroachdb: postgres,
  yugabytedb: postgres,
  sqlite,
  mysql,
  tidb: mysql,
  mssql,
  oracle,
  spanner,
};
