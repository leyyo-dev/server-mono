# Workspaces

- [1][low] Add `@leyyo/server-koa` (npm `koa`)
- [2][low] Add `@leyyo/server-hono` (npm `hono`)
- [3][low] Add `@leyyo/server-elysia` (npm `elysia`)
- [4][acc] Add `@leyyo/server-yandex`: Serverless Containers
- [5][acc] Add `@leyyo/server-aliyun`: Function Compute, Serverless App Engine
- [6][acc] Add `@leyyo/server-oci`: OCI Functions
- [7][acc] Add `@leyyo/server-cloudflare`: Workers
- [8][acc] Add `@leyyo/server-vercel`: Vercel Functions
- [9][acc] Add `@leyyo/server-netlify`: Netlify Functions
- [10][acc] Add `@leyyo/server-tencent`: Serverless Cloud Function
- [11][acc] Add `@leyyo/server-huawei`: FunctionGraph
- [12][acc] Add `@leyyo/server-digital-ocean`: App Platform
- [13][acc] Add `@leyyo/server-scaleway`: Serverless Containers
- [14][acc] Add `@leyyo/server-ibm`: Code Engine

## Not ported from the legacy middleware

- [15][low] Support nested `qs`-style queries (`a[b]=1`) in `parseQuery` when a real need comes;
  filters go in the body of `POST .../filter`

## Reserved `/leyyo/` prefix

- [16][mid] Refuse the `leyyo` FQN scope outside Leyyo's packages, in leyyo/common-mono:
  `@leyyo/core` does not stop an application from taking it (`defineFqnScope('leyyo.x')`,
  `@Fqn('leyyo.x.Y')` and `setFqn` accept any valid FQN), so the owner check of `HttpServer` only
  holds by convention. Core should refuse `leyyo.` FQNs outside Leyyo's packages (e.g. only for
  packages registered with `packageGuard` under `@leyyo/`).
- [17][mid] Check the routes a package hands to the provider directly: `HttpServer.addRoute` is
  checked, but `HttpServerProvider.addRoute` (as leyyo/doc-mono's OpenAPI documents call it,
  through `provider.find(HttpServerProvider)`) and protocol upgrades (`addUpgrade`) skip the
  check; their paths come from the application's options.
