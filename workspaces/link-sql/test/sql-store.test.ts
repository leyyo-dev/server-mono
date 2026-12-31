import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { NewsqlCockroachdb } from '@leyyo/newsql-cockroachdb';
import { NewsqlSpanner } from '@leyyo/newsql-spanner';
import { spanner } from '@leyyo/newsql-spanner/sdk';
import { NewsqlTidb } from '@leyyo/newsql-tidb';
import { NewsqlYugabytedb } from '@leyyo/newsql-yugabytedb';
import { signedLinkStoreSuite } from '@leyyo/server-testing';
import { signedLinks } from '@leyyo/server';
import { SignedLinkSql } from '@leyyo/server-link-sql';
import { sqls, type SqlBase, type SqlServerOptions } from '@leyyo/sql';
import { SqlMssql } from '@leyyo/sql-mssql';
import { SqlMysql } from '@leyyo/sql-mysql';
import { SqlOracle } from '@leyyo/sql-oracle';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { SqlSqlite } from '@leyyo/sql-sqlite';
import { sqlSignedLinkStore } from '../src/sql-signed-link-store.ts';
import { vitestKit } from '@leyyo/test/vitest';

afterEach(async () => {
  // The Spanner connection is the file's own (its block below closes it).
  for (const db of sqls.list().filter((i) => i.name !== 'link-spanner')) {
    await db.close();
  }
  sqls.$testReset();
});

let count = 0;
const sqlite = async (name?: string): Promise<SqlSqlite> => {
  count++;
  const db = SqlSqlite.create(name ?? `link-${String(count)}`)
    .configure({ file: ':memory:' })
    .attach();
  await db.connect();
  return db;
};

// SQLite runs in memory, so the shared suite always runs.
signedLinkStoreSuite('sqlite', async () => {
  const store = sqlSignedLinkStore(await sqlite(), { shouldCreateTables: true });
  await store.open();
  return store;
});

describe('the SQL store', () => {
  test('[server-t361] finds the connection by name; without the table it opens with a developer error', async () => {
    await sqlite('links');
    const store = sqlSignedLinkStore('links');
    assert.equal(store.name, 'sql:links');
    const error = (await testTool.rejectionOf(store.open())) as DeveloperError;
    assert.equal(error.code, 'leyyo.http.signed-link.sql.missing-table');
    await store.applySchema?.();
    await store.open();
    assert.equal(await store.use('a', new Date(Date.now() + 60_000)), true);
    assert.ok(((await store.planSchema?.()) ?? [])[0]?.includes('leyyo_signed_link_uses'));
  });

  test('[server-t362] an unknown name or another kind of object is a developer error', async () => {
    const unknown = (await testTool.rejectionOf(
      sqlSignedLinkStore('none').open(),
    )) as DeveloperError;
    assert.equal(unknown.code, 'leyyo.http.signed-link.sql.not-found');
    const wrong = (await testTool.rejectionOf(
      sqlSignedLinkStore({} as SqlBase).open(),
    )) as DeveloperError;
    assert.equal(wrong.code, 'leyyo.http.signed-link.sql.wrong-kind');
  });

  test('[server-t578] SignedLinkSql attaches the store to signedLinks once, and only after configure', async () => {
    signedLinks.$testReset();
    // The setup reads the schema config at attach; outside a lifecycle the test loads it.
    if (!config.isLoaded) {
      config.load({ sources: [testTool.source({})] });
    }
    const codeOf = (run: () => unknown): string | undefined =>
      (testTool.errorOf(run) as DeveloperError | undefined)?.code;
    assert.equal(
      codeOf(() => SignedLinkSql.create().attach()),
      'leyyo.http.signed-link.sql.not-configured',
    );
    const setup = SignedLinkSql.create().configure({ sql: 'links' });
    assert.equal(
      codeOf(() => setup.configure({ sql: 'links' })),
      'leyyo.http.signed-link.sql.configured',
    );
    const store = setup.attach();
    assert.equal(signedLinks.get(), store);
    assert.equal(store.name, 'sql:links');
    assert.equal(
      codeOf(() => SignedLinkSql.create().configure({ sql: 'links' }).attach()),
      'leyyo.http.signed-link.name-taken',
    );
    await sqlite('links');
    await store.applySchema?.();
    assert.equal(await signedLinks.consume('a', new Date(Date.now() + 60_000)), true);
    assert.equal(await signedLinks.consume('a', new Date(Date.now() + 60_000)), false);
    signedLinks.$testReset();
  });
});

/** A database of the container catalog: its driver, its env prefix and its default port. */
interface ServerCase {
  readonly name: string;
  /** What a real run is recorded against. */
  readonly target: string;
  readonly prefix: string;
  readonly port: number;
  readonly database: string;
  readonly attach: (name: string, options: SqlServerOptions) => SqlBase;
}

// Each database runs when its `{PREFIX}_HOST` is set, with the other keys of its driver (dsr.7.1);
// the table is dropped before each test.
const SERVERS: readonly ServerCase[] = [
  {
    name: 'postgres',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    prefix: 'SQL_POSTGRES',
    port: 5432,
    database: 'leyyo_test',
    attach: (n, o) => SqlPostgres.create(n).configure(o).attach(),
  },
  {
    name: 'mysql',
    target: 'MySQL 8.4 (mysql:8.4)',
    prefix: 'SQL_MYSQL',
    port: 3306,
    database: 'leyyo_test',
    attach: (n, o) => SqlMysql.create(n).configure(o).attach(),
  },
  {
    name: 'mssql',
    target: 'SQL Server 2025 (mcr.microsoft.com/mssql/server:2025-latest)',
    prefix: 'SQL_MSSQL',
    port: 1433,
    database: 'master', // The container's certificate is self-signed.
    attach: (n, o) =>
      SqlMssql.create(n)
        .configure(o)
        .native({ options: { trustServerCertificate: true } })
        .attach(),
  },
  {
    name: 'oracle',
    target: 'Oracle Database 23ai Free (gvenzl/oracle-free:23-slim)',
    prefix: 'SQL_ORACLE',
    port: 1521,
    database: 'FREEPDB1',
    attach: (n, o) => SqlOracle.create(n).configure(o).attach(),
  },
  {
    name: 'cockroachdb',
    target: 'CockroachDB (cockroachdb/cockroach:latest)',
    prefix: 'NEWSQL_COCKROACHDB',
    port: 26257,
    database: 'defaultdb',
    attach: (n, o) => NewsqlCockroachdb.create(n).configure(o).attach(),
  },
  {
    name: 'yugabytedb',
    target: 'YugabyteDB (yugabytedb/yugabyte:latest)',
    prefix: 'NEWSQL_YUGABYTEDB',
    port: 5433,
    database: 'yugabyte',
    attach: (n, o) => NewsqlYugabytedb.create(n).configure(o).attach(),
  },
  {
    name: 'tidb',
    target: 'TiDB (pingcap/tidb:latest)',
    prefix: 'NEWSQL_TIDB',
    port: 4000,
    database: 'test',
    attach: (n, o) => NewsqlTidb.create(n).configure(o).attach(),
  },
];

for (const server of SERVERS) {
  const env = testTool.envOf(server.prefix);
  const host = env['host'];
  describe.skipIf(host === undefined)(`signed links on ${server.name}`, () => {
    vitestKit.useRealRun({
      package: '@leyyo/server-link-sql',
      target: server.target,
      kind: 'container',
    });
    signedLinkStoreSuite(server.name, async () => {
      count++;
      const db = server.attach(`link-${server.name}-${String(count)}`, {
        host: host ?? '',
        port: Number(env['port'] ?? server.port),
        database: env['database'] ?? server.database,
        user: env['user'] ?? '',
        ...(env['password'] === undefined ? {} : { password: env['password'] }),
      });
      await db.connect();
      try {
        await db.execute('DROP TABLE leyyo_signed_link_uses');
      } catch {
        // Not there yet.
      }
      const store = sqlSignedLinkStore(db, { shouldCreateTables: true });
      await store.open();
      return store;
    });
  });
}

// Spanner runs on its emulator when SPANNER_EMULATOR_HOST is set (ly-spanner-emulator; read by
// the library itself), in a database of its own per run.
const spannerHost = testTool.envOf('SPANNER_EMULATOR')['host'];
describe.skipIf(spannerHost === undefined)('spanner', { timeout: 120_000 }, () => {
  vitestKit.useRealRun({
    package: '@leyyo/server-link-sql',
    target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
    kind: 'emulator',
  });
  const project = 'leyyo';
  const instanceId = 'links';
  const databaseId = `links-${Date.now().toString(36)}`;
  let db: NewsqlSpanner | undefined;

  beforeAll(async () => {
    // Off Google Cloud the auth library looks for its metadata server on every call.
    vi.stubEnv('METADATA_SERVER_DETECTION', 'none');
    const client = new spanner.Spanner({ projectId: project });
    try {
      const instance = client.instance(instanceId);
      const [hasInstance] = await instance.exists();
      if (!hasInstance) {
        const [, operation] = await client.createInstance(instanceId, {
          config: 'emulator-config',
          nodes: 1,
          displayName: instanceId,
        });
        await operation.promise();
      }
      const [, operation] = await instance.createDatabase(databaseId);
      await operation.promise();
    } finally {
      await client.close();
    }
    db = NewsqlSpanner.create('link-spanner')
      .configure({ projectId: project, instance: instanceId, database: databaseId })
      .attach();
    await db.connect();
    await sqlSignedLinkStore(db, { shouldCreateTables: true }).open();
  }, 300_000);

  afterAll(async () => {
    await db?.close();
    sqls.$testReset();
  });

  signedLinkStoreSuite('spanner', async () => {
    assert.ok(db !== undefined, 'the Spanner connection did not open');
    const store = sqlSignedLinkStore(db);
    await store.open();
    return store;
  });
});
