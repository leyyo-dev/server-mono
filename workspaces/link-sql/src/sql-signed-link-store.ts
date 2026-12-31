import { container, DeveloperError, Token } from '@leyyo/core';
import type { SignedLinkStore } from '@leyyo/server';
import type * as LeyyoSql from '@leyyo/sql';
import { DIALECTS, type LinkDialect } from './dialects.ts';

/** The module of `@leyyo/sql`, loaded when the store first runs; importing the setup never does. */
type SqlModule = typeof LeyyoSql;
type SqlBase = LeyyoSql.SqlBase;

/** Options of the SQL store of signed links (`SignedLinkSql.configure`). */
export interface SqlSignedLinkStoreOptions {
  /**
   * Creates the table and its index whenever the store opens. Without it the schema step
   * `signed-link` of `@leyyo/core` makes them (`leyyo run core.schema`, or at the start where
   * `schemaSteps.isOnStart` says so), and a missing table fails the first link.
   */
  readonly shouldCreateTables?: boolean;
}

/** A SQL connection, given by its name in `sqls`, a DI token or the object itself (`prv.6.3`). */
export type SqlRef = string | Token<SqlBase> | SqlBase;

/**
 * The marks of the links made for one use on a SQL connection of `@leyyo/sql` (PostgreSQL,
 * CockroachDB, YugabyteDB, SQLite, MySQL, TiDB, SQL Server, Oracle, Spanner): the table
 * `leyyo_signed_link_uses` (`link_id` the key, `expires_at` the end in epoch milliseconds). A mark is an
 * insert on the key, so of two calls at once one marks the link.
 */
class SqlSignedLinkStore implements SignedLinkStore {
  private readonly _ref: SqlRef;
  private readonly _shouldCreateTables: boolean;
  private _db: SqlBase | undefined;
  private _dialect: LinkDialect | undefined;
  private _module: Promise<SqlModule> | undefined;

  constructor(ref: SqlRef, options: SqlSignedLinkStoreOptions) {
    this._ref = ref;
    this._shouldCreateTables = options.shouldCreateTables ?? false;
  }

  get name(): string {
    return `sql:${this._db?.name ?? (typeof this._ref === 'string' ? this._ref : '?')}`;
  }

  /**
   * Resolves the connection and checks the table (or creates it).
   * @throws {DeveloperError} `leyyo.http.signed-link.sql.not-found`, `.wrong-kind`,
   * `.unsupported-database`, `.missing-table`.
   */
  async open(): Promise<void> {
    const { db, d, m } = await this._connect();
    if (this._shouldCreateTables) {
      for (const statement of d.ddl) {
        await db.execute(statement);
      }
      return;
    }
    try {
      await this._run('SELECT link_id, expires_at FROM leyyo_signed_link_uses WHERE 1 = 0', []);
    } catch (e) {
      if (!(e instanceof m.SqlQueryError)) {
        throw e;
      }
      const error = new DeveloperError(
        'leyyo.http.signed-link.sql.missing-table',
        'The table leyyo_signed_link_uses is missing or lacks columns; make it with the schema step signed-link or set shouldCreateTables',
        {
          database: db.name,
          hint: 'The store marks used links in leyyo_signed_link_uses; it does not create it unless asked.',
          fix: "Run the schema step signed-link (leyyo run core.schema), or let the store create it: SignedLinkSql.create().configure({ sql: 'main', shouldCreateTables: true }).attach().",
        },
      );
      error.$causes.push(e);
      throw error;
    }
  }

  async use(id: string, expiresAt: Date): Promise<boolean> {
    const { d, m } = await this._connect();
    try {
      const { affected } = await this._run(d.insert, [id, expiresAt.getTime()]);
      return !d.ignoresTaken || affected > 0;
    } catch (e) {
      if (e instanceof m.SqlDuplicateError) {
        return false;
      }
      throw e;
    }
  }

  async prune(before: Date): Promise<number> {
    const { affected } = await this._run(
      'DELETE FROM leyyo_signed_link_uses WHERE expires_at < {1}',
      [before.getTime()],
    );
    return affected;
  }

  async planSchema(): Promise<readonly string[]> {
    return (await this._connect()).d.ddl;
  }

  async applySchema(): Promise<void> {
    const { db, d } = await this._connect();
    for (const statement of d.ddl) {
      await db.execute(statement);
    }
  }

  /** Runs a statement written with `{n}` markers. */
  private async _run(
    sql: string,
    values: readonly unknown[],
  ): Promise<{ readonly affected: number }> {
    const { db, d } = await this._connect();
    const rendered = d.render(sql, values);
    const result = await db.execute(rendered.sql, rendered.params);
    return { affected: result.affected };
  }

  /**
   * The connection of the reference and the dialect of its database, resolved once, with the
   * module of `@leyyo/sql` loaded on the first call.
   * @throws {DeveloperError} `leyyo.http.signed-link.sql.unsupported-database` and those of
   * `_resolve`.
   */
  private async _connect(): Promise<{
    readonly db: SqlBase;
    readonly d: LinkDialect;
    readonly m: SqlModule;
  }> {
    this._module ??= import('@leyyo/sql');
    const m = await this._module;
    if (this._db !== undefined && this._dialect !== undefined) {
      return { db: this._db, d: this._dialect, m };
    }
    const db = this._resolve(m);
    const dialect = DIALECTS[db.tech];
    if (dialect === undefined) {
      const supported = Object.keys(DIALECTS).join(', ');
      throw new DeveloperError(
        'leyyo.http.signed-link.sql.unsupported-database',
        `The SQL store of signed links supports ${supported}, not ${db.tech}`,
        {
          database: db.name,
          tech: db.tech,
          hint: `The store writes SQL of its own per database; it has it for ${supported} only.`,
          fix: 'Give a connection of a supported database, or use @leyyo/server-link-document.',
        },
      );
    }
    this._db = db;
    this._dialect = dialect;
    return { db, d: dialect, m };
  }

  /** The connection of the reference (`prv.6.3`). */
  private _resolve(m: SqlModule): SqlBase {
    const ref = this._ref;
    if (typeof ref === 'string') {
      const found = m.sqls.find(ref);
      if (found === undefined) {
        throw new DeveloperError(
          'leyyo.http.signed-link.sql.not-found',
          `No SQL connection is named "${ref}"; attach it before the application starts`,
          {
            name: ref,
            hint: 'A name is looked up in the pool of SQL connections (sqls) when the store opens.',
            fix: `Create the connection with the name "${ref}" (e.g. SqlPostgres.create('${ref}').configure(...).attach()), or pass the connection itself.`,
          },
        );
      }
      return found;
    }
    const value: unknown = ref instanceof Token ? container.get(ref) : ref;
    if (!(value instanceof m.SqlBase)) {
      throw new DeveloperError(
        'leyyo.http.signed-link.sql.wrong-kind',
        'The store takes a SQL connection',
        {
          given: typeof value,
          hint: 'SignedLinkSql takes a connection of @leyyo/sql: its name in sqls, its token or the object.',
          fix: "SignedLinkSql.create().configure({ sql: 'main' }).attach(), or the connection .attach() returned as sql.",
        },
      );
    }
    // `instanceof` on the module's class reads its type arguments as `any`.
    return value as SqlBase;
  }
}

/**
 * The store of signed links on a SQL connection, given by name, token or object (`prv.6.3`);
 * `SignedLinkSql.attach()` makes it, tests call it directly.
 */
export function sqlSignedLinkStore(
  ref: SqlRef,
  options: SqlSignedLinkStoreOptions = {},
): SignedLinkStore {
  return new SqlSignedLinkStore(ref, options);
}
