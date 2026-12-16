<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

          ░██                           ░██    ░████░██
          ░██                           ░██   ░██   ░██
 ░███████ ░██ ░███████ ░██    ░██ ░████████░████████░██ ░██████  ░██░████░███████
░██    ░██░██░██    ░██░██    ░██░██    ░██   ░██   ░██      ░██ ░███   ░██    ░██
░██       ░██░██    ░██░██    ░██░██    ░██   ░██   ░██ ░███████ ░██    ░█████████
░██    ░██░██░██    ░██░██   ░███░██   ░███   ░██   ░██░██   ░██ ░██    ░██
 ░███████ ░██ ░███████  ░█████░██ ░█████░██   ░██   ░██ ░█████░██░██     ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 cloudflare
🟩 workers
🟩 web-standard
🟩 serverless
🟩 provider
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/server-cloudflare

The Cloudflare servers of the Leyyo platform: Cloudflare Workers serve the routes of
`@leyyo/server`. The Worker's `fetch` handler turns a request into a Leyyo call as on
`@leyyo/server-fetch`, which this package builds on, and its answer into a `Response`, streamed
when it streams.

```bash
npm install @leyyo/server-cloudflare @leyyo/server-fetch @leyyo/server @leyyo/core
```

```ts
import { CloudflareWorkersProvider } from '@leyyo/server-cloudflare';
import './orders.controller.ts';

CloudflareWorkersProvider.create().http({ contextPath: 'orders-api' }).attach();
export default { fetch: CloudflareWorkersProvider.handler() };
```

```toml
# wrangler.toml
compatibility_flags = ["nodejs_compat"]
```

- **The peer** (`HttpRequest.peer`) is the `CF-Connecting-IP` header, which Cloudflare writes for
  every request it hands to a Worker; `.workers({ peerOf })` tells another one (a Worker that only
  other Workers call through a service binding gets their headers).
- **The ray id** (`CF-Ray`) is the call's invocation id (`faasCall.invocationId`) and, unless
  `.workers({ correlateRayId: false })`, the correlation id of a request without one
  (server-t612, server-t613).
- **Deferred work** (`asl.defer`) goes to the Worker's `ctx.waitUntil`; the answer never waits for
  it (server-t613).
- **Config**: with `nodejs_compat` and a compatibility date from 2025-04-01
  (`nodejs_compat_populate_process_env`), the Worker's text variables and secrets are in
  `process.env`, where the config of `@leyyo/core` reads them (server-t612). Other bindings (KV,
  R2, D1, queues) come from `env` of `cloudflare:workers`.
- It passes `serverSuite` of `@leyyo/server-testing`, as every provider does
  (`test/workers.test.ts`), and runs on workerd, the runtime of Workers, through Miniflare
  (server-t612: a query, a JSON body, an endless event stream, the peer, the ray id and a text
  binding); no Cloudflare account is needed. **The first call starts the application.**
- What a Worker needs besides (bundling of your own, compression, static files) is in the README
  of `@leyyo/server-fetch`.
