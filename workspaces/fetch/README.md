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
(`Deno.serve`), Vercel and Netlify functions, and frameworks built on `fetch`.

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
- It passes `serverSuite` of `@leyyo/server-testing`, as every provider does.
- **The peer** (`HttpRequest.peer`, what `@leyyo/caller-ip` and the trusted gateways read): a
  `Request` carries no address, so `.fetch({ peerOf })` tells it from the platform: Bun's
  `server.requestIP(request)?.address`, Deno's `info.remoteAddr.hostname`, the `CF-Connecting-IP`
  header that Cloudflare writes. Without it a request has no peer.
- **Deferred work** (`asl.defer`, `backgroundWork.defer`): with the platform's `waitUntil` (the
  third argument of the handler, `{ waitUntil }`), it goes to the platform and the answer does
  not wait (server-t474). Without one the answer waits for it at most `settleMs` (`0` by default:
  a server that keeps running finishes it on its own; give a limit on a platform that freezes the
  process after the answer, server-t475).
- **Answers are read to their end** before they are sent, as on every function platform: an
  `@EventStream` route is warned of (`leyyo.http.event.stream.buffered`), and an endless one is
  stopped after `requestTimeoutMs`.
- A header of several values (`Set-Cookie`) goes once per value.

## Where it runs

It runs on Node.js 24 and on runtimes with its built-in modules (Bun, Deno): the body reader and
the answer of `@leyyo/server` use `node:` modules (busboy for multipart forms, zlib for
compression). Runtimes without them (Cloudflare Workers without `nodejs_compat`, Vercel's edge
runtime) need the web versions of those parts first (todo server-73).
