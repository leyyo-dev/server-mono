<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

 ░███████░██    ░██░████████ ░██░████░███████  ░███████░███████
░██    ░██░██  ░██ ░██    ░██░███   ░██    ░██░██     ░██
░█████████ ░█████  ░██    ░██░██    ░█████████ ░███████░███████
░██       ░██  ░██ ░███   ░██░██    ░██              ░██     ░██
 ░███████░██    ░██░██░█████ ░██     ░███████  ░███████░███████
                   ░██
                   ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 express
🟩 provider
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (express).

# @leyyo/server-express

The Express HTTP server of the Leyyo platform: Express serves the routes of `@leyyo/server`. The routes, the input pipeline, the errors and the answers are Leyyo's; Express only takes the requests and writes the answers.

```bash
npm install @leyyo/server-express @leyyo/server @leyyo/core
```

```ts
import { ExpressProvider } from '@leyyo/server-express';

ExpressProvider.create()
  .express({ settings: { 'x-powered-by': false } })
  .http({ port: 8040, contextPath: 'orders-api' })
  .attach();
```

Bodies are read by Leyyo (`readBody` of `@leyyo/server`): JSON up to `bodyLimitBytes`, multipart forms up to `uploadLimitBytes` (`bodyLimitBytes` on a route without uploads); no Express body parser is needed. The query is read by `parseQuery` of `@leyyo/server`, as on every provider (every key an own property, repeated keys as lists), and paths match case-sensitively (`case sensitive routing`, Express's default is off), as on the own router and Fastify: `/Orders` is not `/orders`; `.express({ settings })` may change either. A case-insensitive controller (`@Controller({ isCaseInsensitive: true })` of `@leyyo/server`) is found by its own spelling: a first middleware rewrites `req.url` to the route's spelling before Express routes, and the handler still sees the path as it came (`originalUrl`). Express takes the first route that matches, so the routes are handed to it at `listen`, sorted by specificity (`compareRoutePaths` of `@leyyo/server`): a fixed part wins over a `:param`, as on every provider. A `HEAD` route (`@Head` of `@leyyo/common-http`) is handed to Express before the `GET` route of its path, since Express answers `HEAD` with the first `GET` route that matches otherwise. An error Express raises itself (a path parameter that is not valid percent-encoding) gets Leyyo's error answer with its headers, never Express's page with the stack (server-t115). `server` is the `node:http` server while it listens; its timeouts are those of `.http(...)` (`requestTimeoutMs` 300 s, `headersTimeoutMs` 60 s, `keepAliveTimeoutMs` 72 s by default).

The peer of a call (`HttpRequest.peer`, what `@leyyo/caller-ip` and the trusted gateways of `@leyyo/caller-gateway` read) is the socket's `remoteAddress`, whatever `trust proxy` says: that setting only changes `req.ip`, which Leyyo keeps in `HttpRequest.ip` for logs. Leave `trust proxy` off; the client behind trusted proxies is `caller.ip` of `@leyyo/caller-ip` (`CALLER_IP_TRUSTED_PROXIES`).

Express is installed by this package only; import it from here when the application needs it: `import { express } from '@leyyo/server-express'`. `native` is the Express application.
