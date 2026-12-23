<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/server-mono

The HTTP server of the Leyyo platform for Node.js: the server (`@leyyo/server`) and its providers,
the frameworks and the clouds that serve its routes. The core (`@leyyo/core`) and the HTTP contract
(`@leyyo/common-http`) live in leyyo/common-mono and are installed from the registry. Each workspace versions on its own.

| Workspace     | Folder                     | Package                       | What it is                                                                            |
| ------------- | -------------------------- | ----------------------------- | ------------------------------------------------------------------------------------- |
| base          | `workspaces/base`          | `@leyyo/server`               | the server and the `http-server` area (`x-be-component`)                              |
| testing       | `workspaces/testing`       | `@leyyo/server-testing`       | the shared provider, store and guard tests, on Vitest; a dev dependency of tests only |
| node          | `workspaces/node`          | `@leyyo/server-node`          | the `node:http` server (`x-be-component`)                                             |
| express       | `workspaces/express`       | `@leyyo/server-express`       | the Express server (`x-be-component`)                                                 |
| fastify       | `workspaces/fastify`       | `@leyyo/server-fastify`       | the Fastify server (`x-be-component`)                                                 |
| koa           | `workspaces/koa`           | `@leyyo/server-koa`           | the Koa server (`x-be-component`)                                                     |
| aws           | `workspaces/aws`           | `@leyyo/server-aws`           | the AWS servers: Lambda (`x-be-component`)                                            |
| azure         | `workspaces/azure`         | `@leyyo/server-azure`         | the Azure servers: Azure Functions (`x-be-component`)                                 |
| gcp           | `workspaces/gcp`           | `@leyyo/server-gcp`           | the Google Cloud servers: Cloud Run functions (`x-be-component`)                      |
| fetch         | `workspaces/fetch`         | `@leyyo/server-fetch`         | a standard `Request` to a `Response`: Bun, Deno, fetch platforms (`x-be-component`)   |
| hono          | `workspaces/hono`          | `@leyyo/server-hono`          | a Hono application on Node.js and the fetch runtimes (`x-be-component`)               |
| elysia        | `workspaces/elysia`        | `@leyyo/server-elysia`        | an Elysia application on Node.js, Bun and the fetch runtimes (`x-be-component`)       |
| cloudflare    | `workspaces/cloudflare`    | `@leyyo/server-cloudflare`    | the Cloudflare servers: Workers (`x-be-component`)                                    |
| render        | `workspaces/render`        | `@leyyo/server-render`        | `@Render`: a route answered as an HTML page of a template (`x-be-component`)          |
| link-sql      | `workspaces/link-sql`      | `@leyyo/server-link-sql`      | the marks of signed links made for one use on a SQL connection (`x-be-component`)     |
| link-document | `workspaces/link-document` | `@leyyo/server-link-document` | the marks of signed links made for one use on a document store (`x-be-component`)     |
| platform      | `workspaces/platform`      | `@leyyo/platform`             | the platform catalog and the presets of the container platforms (`x-be-component`)    |

`/leyyo/` (below the context path) is reserved for the endpoints Leyyo defines; `@leyyo/server`
refuses a route of the application there at startup (see `workspaces/base/README.md`). Routes are
matched by specificity on every provider (a fixed part before a `:param`), and checked once at
startup: a route that cannot work, or one without security in production or staging, is a developer
warning and is closed, never a stop (server-t83, server-t259).

## Commands

| Command                    | What it does                                              |
| -------------------------- | --------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests         |
| `npm run build`            | builds every workspace into its `dist/`                   |
| `npm test`                 | runs the tests of every workspace                         |
| `npm run test:dist`        | runs the tests against the built `dist/` output           |
| `npm run bench`            | times a request, a start and the first minute (see below) |
| `npm run fix`              | formats and fixes lint problems                           |
| `leyyo commit "<message>"` | commits everything, raising the build number when needed  |
| `leyyo publish`            | pushes, tests, builds and publishes what Verdaccio lacks  |

`npm run bench` runs the benches of `workspaces/base/bench` and `workspaces/node/bench`
(`vitest bench --run`): a later request through the memory server and through `node:http`, start
to first answer with 10, 100 and 500 routes, and the first calls of a process. All but the first
run the built packages, so `npm run build` comes first (they are skipped without a `dist`). The
numbers and what they led to are in `docs/design.md`.
