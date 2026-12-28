<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

░██
░██
░████████  ░███████ ░████████  ░███████
░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 hono
🟩 web-standard
🟩 provider
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/server-hono

The Hono server of the Leyyo platform: a Hono application serves the routes of `@leyyo/server`,
on every runtime that hands Hono a standard `Request` (Bun, Deno, Cloudflare Workers, Vercel,
Netlify), and on Node.js on a port of its own (`HonoNodeProvider`). The routes, the input pipeline, the errors and the answers are Leyyo's; a request is
turned into a Leyyo call as on `@leyyo/server-fetch`, which this package builds on.

```bash
npm install @leyyo/server-hono @leyyo/server-fetch @leyyo/server @leyyo/core
```

```ts
import { HonoProvider } from '@leyyo/server-hono';
import './orders.controller.ts';

HonoProvider.create().http({ contextPath: 'orders-api' }).attach();
export default { fetch: HonoProvider.handler() };
```

On Node.js, Bun and Deno the application's assets (`types.json` of `leyyo extract`, texts, static
files) are the `assets` folder next to the module that calls `HonoProvider.handler()`, the entry
module, when it has one: a function platform runs its own main script, so the folder next to
`process.argv[1]` is not the application's. A folder the application chose itself
(`packageAssets.useAppDir(...)`) still wins (server-t649).

With Hono's own middleware and routes, on an application of yours that mounts Leyyo's after them:

```ts
import { Hono, HonoProvider } from '@leyyo/server-hono';

const leyyo = HonoProvider.create().http({ contextPath: 'orders-api' }).attach();
const app = new Hono();
app.use(async (c, next) => {
  await next();
  c.header('Served-By', 'hono');
});
app.get('/health', (c) => c.text('ok'));
app.route('/', leyyo.native);
export default { fetch: HonoProvider.handler(app) };
```

- **One route of Hono**: Leyyo's routes are one route (`*`) of the Hono application (`native`),
  matched by Leyyo's own router, so they match alike on every provider (the most specific first,
  case, `HEAD` by the `GET` route, 405 and `OPTIONS` with `Allow`, server-t83). That route takes
  every request that reaches it: Hono's middleware and routes go on an application of yours,
  before it mounts `native` (server-t606). A middleware that reads the body (`c.req.json()`)
  leaves none for Leyyo.
- `.hono({ app, peerOf, settleMs })`: `app` is the options of `new Hono(options)`; `peerOf` and
  `settleMs` are those of `@leyyo/server-fetch`: the address of the client from the platform
  (it gets the platform's bindings, `c.env`, server-t607), and how long a call without a
  `waitUntil` waits for its deferred work. The work a call defers goes to the platform's
  `waitUntil` (`c.executionCtx`) when it has one (server-t607), else the answer goes out at once
  (server-t608).
- It passes `serverSuite` of `@leyyo/server-testing` through `native.fetch`, as every provider
  does (`test/hono.test.ts`).
- **The first call starts the application** (`lifecycle.startOnce()` of `@leyyo/core`).
- **No port** for `HonoProvider`: the platform calls the handler. On Node.js use `HonoNodeProvider`
  (below).
- What a runtime other than Node.js needs (`nodejs_compat` on Workers, bundling, compression) is
  in the README of `@leyyo/server-fetch`.

## On Node.js: `HonoNodeProvider`

`@leyyo/server-hono/node` listens on a port itself, on `node:http`, with the timeouts, the limits
and the drain on close of every provider on it; it passes `serverSuite` and `inputSuite` of
`@leyyo/server-testing` over the network (`test/node.test.ts`, `test/input.test.ts`).

```ts
import { HonoNodeProvider } from '@leyyo/server-hono/node';

const hono = HonoNodeProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();
hono.native.use(async (c, next) => {
  c.header('Served-By', 'hono');
  await next();
});
hono.native.get('/orders-api/health', (c) => c.text('ok'));
```

- Hono's middleware and routes added to `native` before the start run first; at `listen` Leyyo's
  route (`*`) is added after them and answered by Leyyo's router, as on `@leyyo/server-node`. The
  headers a middleware set before `next()` go with Leyyo's answer; an error it throws gets Leyyo's
  error answer (server-t614). Headers set after `next()` come too late: Leyyo wrote the answer.
- The target is checked as it came, before Hono sees it (dot segments, `//`, backslashes are 400),
  and the peer is the socket's address. A body of Hono's own route that breaks half way (a proxied
  upstream) cuts its connection only; it ended the process before (server-t742). The body stays Leyyo's: Hono's middleware and routes get a
  request without it.
- Not `@hono/node-server`: it turns the request into a `Request` with its URL normalized, writes
  the answer itself and has no drain on close; eight tests of the shared suite failed on it
  (2026-12-16).

Hono is installed by this package only; import it from here when the application needs it:
`import { Hono } from '@leyyo/server-hono'`. `native` is the Hono application.
