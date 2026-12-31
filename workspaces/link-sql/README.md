<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

░██░██          ░██                                 ░██
░██             ░██                                 ░██
░██░██░████████ ░██    ░██       ░███████  ░████████░██
░██░██░██    ░██░██   ░██░██████░██       ░██    ░██░██
░██░██░██    ░██░███████         ░███████ ░██    ░██░██
░██░██░██    ░██░██   ░██              ░██░██   ░███░██
░██░██░██    ░██░██    ░██       ░███████  ░█████░██░██
                                                 ░██
                                                 ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 signed-links
🟩 sql
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/server-link-sql

The marks of signed links made for one use (`signedRoutes.url(..., { once: true })` and
`@Signed({ once: true })` of `@leyyo/server`) on a SQL connection of `@leyyo/sql`: PostgreSQL,
CockroachDB, YugabyteDB, SQLite, MySQL, TiDB, SQL Server, Oracle and Spanner.

```bash
npm install @leyyo/server-link-sql @leyyo/server @leyyo/sql @leyyo/core
```

```ts
import { SignedLinkSql } from '@leyyo/server-link-sql';

SignedLinkSql.create().configure({ sql: 'main' }).attach(); // the connection by its name, token or object
```

- `SignedLinkSql.create(name = 'main')` starts the setup, `configure({ sql, shouldCreateTables })`
  names the connection (once: a second call is `leyyo.http.signed-link.sql.configured`), and
  `attach()` builds the store and hands it to `signedLinks.attach(name, store)` of
  `@leyyo/server` (without `configure` it is `leyyo.http.signed-link.sql.not-configured`); links
  run on `main` (server-t578). `@leyyo/sql` is loaded when the store first runs, not when the
  setup is imported.

- The table `leyyo_signed_link_uses` holds a row per used link: `link_id` (the key) and `expires_at`
  (the end of the link, epoch milliseconds), with the index `ix_leyyo_signed_link_uses_expires`. A mark is
  an insert on the key, so of two calls at once one marks the link; the other is refused.
- The schema step `signed-link` makes it (`leyyo run core.schema`, or at the start where
  `schemaSteps.isOnStart` says so); `shouldCreateTables: true` of `configure` makes it whenever the
  store opens.
  Without it a missing table is the developer error `leyyo.http.signed-link.sql.missing-table`.
- The marks of ended links are deleted at most once an hour, on a use (server-t469).
- Developer errors: `leyyo.http.signed-link.sql.not-found` (no connection of the name),
  `.wrong-kind`, `.unsupported-database`.
- Tested with `signedLinkStoreSuite` of `@leyyo/server-testing`: SQLite always, the other
  databases when their `*_HOST` (or `SPANNER_EMULATOR_HOST`) is set.
