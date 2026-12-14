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
░████████  ░███████  ░████████ ░███████
░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██░█████████
░██    ░██░██    ░██░██   ░███░██
░██    ░██ ░███████  ░█████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 node-http
🟩 provider
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (node:http).

# @leyyo/server-node

The `node:http` server of the Leyyo platform: the routes of `@leyyo/server` on Node's own HTTP server, without a framework. The smallest footprint and the fastest start, for containers (Google Cloud Run, Azure Container Apps, AWS App Runner and Fargate, Yandex Serverless Containers, Alibaba SAE).

```bash
npm install @leyyo/server-node @leyyo/server @leyyo/core
```

```ts
import { NodeHttpProvider } from '@leyyo/server-node';

NodeHttpProvider.create()
  .node({ keepAliveTimeoutMs: 65_000 })
  .http({ port: 8040, contextPath: 'orders-api' })
  .attach();
```

Bodies are read by Leyyo (`readBody` of `@leyyo/server`): JSON within `bodyLimitBytes`, multipart forms within `uploadLimitBytes` (`bodyLimitBytes` on a route without uploads). `native` is the `node:http` server. The peer of a call and its `ip` (`HttpRequest.peer`, `ip`) are both the socket's `remoteAddress`. Its timeouts are those of `.http(...)` (`requestTimeoutMs` 300 s, `headersTimeoutMs` 60 s, `keepAliveTimeoutMs` 72 s by default); `keepAliveTimeoutMs` and `requestTimeoutMs` of `.node(...)` win over them.
