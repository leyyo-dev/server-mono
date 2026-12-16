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
░██    ░██░███████  ░██████
░██   ░██░██    ░██      ░██
░███████ ░██    ░██ ░███████
░██   ░██░██    ░██░██   ░██
░██    ░██░███████  ░█████░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 koa
🟩 node-only
🟩 provider
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (koa).

# @leyyo/server-koa

The Koa HTTP server of the Leyyo platform: Koa serves the routes of `@leyyo/server`. The routes,
the input pipeline, the errors and the answers are Leyyo's; Koa runs its middleware and hands the
request over.

```bash
npm install @leyyo/server-koa @leyyo/server @leyyo/core
```

```ts
import { KoaProvider } from '@leyyo/server-koa';

const koa = KoaProvider.create()
  .koa({ proxy: false })
  .http({ port: 8040, contextPath: 'orders-api' })
  .attach();
koa.native.use(async (ctx, next) => {
  ctx.set('Served-By', 'koa');
  await next();
});
```

- **Leyyo's router at the end of Koa's middleware**: Koa has no router of its own, so Leyyo's
  routes are matched by Leyyo's router, as on `@leyyo/server-node` (the most specific first,
  `HEAD`, 405 and `OPTIONS` with `Allow`). Its middleware is appended at `listen`, after the
  middleware the application added to `native`, which may set headers or answer a request itself
  (server-t609).
- Bodies are read by Leyyo (`readBody` of `@leyyo/server`): JSON up to `bodyLimitBytes`,
  multipart forms up to `uploadLimitBytes`; no Koa body parser is needed. Leyyo writes the answer
  on the Node.js response itself (`ctx.respond = false`), with streams as they come.
- An error a Koa middleware throws gets Leyyo's error answer with its headers, never Koa's text
  (server-t609).
- The peer of a call (`HttpRequest.peer`) is the socket's address, whatever Koa's `proxy` says:
  that setting only changes `ctx.ip` for Koa's middleware. The client behind trusted proxies is
  `caller.ip` of `@leyyo/caller-ip`.
- `server` is the `node:http` server while it listens; its timeouts, limits and the drain on close
  are those of every provider on `node:http` (`.http(...)`). It passes `serverSuite` and
  `inputSuite` of `@leyyo/server-testing`.

Koa is installed by this package only; import it from here when the application needs it:
`import { Koa } from '@leyyo/server-koa'`. `native` is the Koa application.
