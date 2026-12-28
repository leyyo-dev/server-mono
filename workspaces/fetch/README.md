<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

    ░████           ░██            ░██
   ░██              ░██            ░██
░████████░███████░████████░███████ ░████████
   ░██  ░██    ░██  ░██  ░██    ░██░██    ░██
   ░██  ░█████████  ░██  ░██       ░██    ░██
   ░██  ░██         ░██  ░██    ░██░██    ░██
   ░██   ░███████    ░████░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 fetch
🟩 web-standard
🟩 serverless
🟩 provider
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/server-fetch

The fetch server of the Leyyo platform: a standard `Request` answered by the routes of
`@leyyo/server` as a `Response`, with the same input pipeline, errors and answers as a listening
server. It serves wherever a platform hands a `Request` to a function: Bun (`Bun.serve`), Deno
(`Deno.serve`), Cloudflare Workers, Vercel and Netlify functions, and frameworks built on `fetch`.

```bash
npm install @leyyo/server-fetch @leyyo/server @leyyo/core
```

The entry module attaches the provider and hands its handler to the platform:

```ts
import { FetchProvider } from '@leyyo/server-fetch';
import './orders.controller.ts';

FetchProvider.create().http({ contextPath: 'orders-api' }).attach();
export default { fetch: FetchProvider.handler() };
```

On Bun, with the address of the client:

```ts
FetchProvider.create()
  .fetch({ peerOf: (request) => server.requestIP(request)?.address })
  .http({ contextPath: 'orders-api' })
  .attach();
const handler = FetchProvider.handler();
const server = Bun.serve({ port: 7200, fetch: (request) => handler(request) });
```

- The first call starts the application (`lifecycle.startOnce()` of `@leyyo/core`: the calls that
  come during the start wait for it); later calls reuse it.
- On Node.js, Bun and Deno the application's assets (`types.json` of `leyyo extract`, texts, static
  files) are the `assets` folder next to the module that calls `FetchProvider.handler()`, the
  entry module, when it has one: a function platform (Vercel, Netlify) runs its own main script,
  so the folder next to `process.argv[1]` is not the application's. A folder the application
  chose itself (`packageAssets.useAppDir(...)`) still wins; a bundle of an edge runtime
  (`BundledAssetSource`) is not touched (server-t648).
- It passes `serverSuite` of `@leyyo/server-testing`, as every provider does.
- **The peer** (`HttpRequest.peer`, what `@leyyo/caller-ip` and the trusted gateways read): a
  `Request` carries no address, so `.fetch({ peerOf })` tells it from the platform: Bun's
  `server.requestIP(request)?.address`, Deno's `info.remoteAddr.hostname`, the `CF-Connecting-IP`
  header that Cloudflare writes. Without it a request has no peer.
- **Deferred work** (`asl.defer`, `backgroundWork.defer`): with the platform's `waitUntil` (the
  third argument of the handler, `{ waitUntil }`), it goes to the platform and the answer does
  not wait (server-t474). Without one the answer waits for it at most `settleMs` (`0` by default:
  a server that keeps running finishes it on its own; give a limit on a platform that freezes the
  process after the answer, server-t475). **Behaviour change (2026-12-24):** it waits only for the
  work this call deferred, no longer for all the deferred work of the process (server-t730).
- **Streamed answers go out as they come** (`@EventStream`, a file a route streams): the body of
  the `Response` is a `ReadableStream` that reads the next chunk when the platform asks for it,
  so a slow client holds the handler's items back. A client that leaves cancels the body: the
  handler's items stop, and the call's signal (`ctx.signal`) aborts with `ClientGoneError`, as it
  does when the platform aborts `request.signal` before the answer (server-t477). A failing NDJSON
  stream breaks the answer; an SSE stream ends with its `error` event. Other answers are whole.
- A header of several values (`Set-Cookie`) goes once per value.

## Building on it

`FetchServerProvider` is the base of this provider and of those built on a standard `Request`:
`@leyyo/server-hono`, `@leyyo/server-elysia` and `@leyyo/server-cloudflare`. A subclass gives its
own `native`, setup and handler and calls `this.fetch(request, env, context)`; the options of
`FetchOptions` (`peerOf`, `settleMs`) go to its constructor. A platform that names its invocations
sets `invocationIdOf` (the call's `faasCall.invocationId`) and `correlatesInvocation` (that id is
the correlation id of a request without one), as the Workers provider does with `CF-Ray`.

## Where it runs

Tested on Node.js 24 (`serverSuite`), on workerd (the runtime of Cloudflare Workers, through
Miniflare), on Bun 1.4 and on Deno 2.9 (server-t478, 2026-12-03: a query, a JSON body, a multipart
upload, ETags and an endless event stream). `npm test` runs workerd;
`SERVER_FETCH_RUNTIMES=bun,deno npm test` adds Bun and Deno in their Docker images (`oven/bun:1`,
`denoland/deno`).

- **`node:` modules**: the body reader and the answer of `@leyyo/server` use them (busboy for
  multipart forms, zlib for compression, `node:crypto` for ETags), and so do parts of
  `@leyyo/core`. Bun and Deno have them; on Cloudflare Workers turn on `nodejs_compat`
  (`compatibility_flags = ["nodejs_compat"]` in `wrangler.toml`). A runtime without them (Vercel's
  edge runtime) cannot run it.
- **Bundling**: wrangler bundles the application with `nodejs_compat` as it is. A bundle of your
  own (esbuild) leaves `node:*` external and gives the CommonJS dependencies a `require`
  (busboy requires `stream`), as the edge test does:
  `banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('file:///worker.mjs');" }`.
- **Compression**: Cloudflare, Deno Deploy, Vercel and Netlify compress answers themselves, and
  Workers see an `Accept-Encoding` the platform rewrote; leave `compression` off there (it is off
  by default). Turn it on (`.http({ compression: true })`) on Bun or Deno serving clients directly.
- **Static files** (`httpStatic`) read the file system (`node:fs`); on Workers serve them from the
  platform's static assets instead.
- **Deno** warns once that `Deno.serve` aborts `request.signal` after an answer was delivered
  (its legacy behavior). The provider stops listening to the signal once the answer is whole, so
  nothing is aborted by it; `--unstable-no-legacy-abort` turns the warning off.
- The Node.js version check of the function platforms (`leyyo.server.platform.node`) runs only on
  Node.js: Bun, Deno and workerd give the version of their compatibility layer.
