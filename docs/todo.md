# Workspaces

- @leyyo/server-express - npm > express
- @leyyo/server-fastify - npm > fastify @later if it's not started yet
- @leyyo/server-koa - npm > koa @later if it's not started yet
- @leyyo/server-hono - npm > hono @later if it's not started yet
- @leyyo/server-elysia - npm > elysia @later if it's not started yet
- @leyyo/server-aws - Lambda
- @leyyo/server-azure - Azure Functions
- @leyyo/server-gcp - Cloud Run functions; a Cloud Run service (container) runs @leyyo/server-node, express or fastify as it is
- @leyyo/server-yandex - Serverless Containers @later if it's not started yet
- @leyyo/server-aliyun - Function Compute, Serverless App Engine @later if it's not started yet
- @leyyo/server-oci - OCI Functions @later if it's not started yet
- @leyyo/server-cloudflare - Workers @later if it's not started yet
- @leyyo/server-vercel - Vercel Functions @later if it's not started yet
- @leyyo/server-netlify - Netlify Functions @later if it's not started yet
- @leyyo/server-tencent - Serverless Cloud Function @later if it's not started yet
- @leyyo/server-huawei - FunctionGraph @later if it's not started yet
- @leyyo/server-digital-ocean - App Platform @later if it's not started yet
- @leyyo/server-scaleway - Serverless Containers @later if it's not started yet
- @leyyo/server-ibm - Code Engine @later if it's not started yet

## Not ported from the legacy middleware

- Nested `qs`-style queries (`a[b]=1`) for `parseQuery` @later when a real need comes; filters go in the body of `POST .../filter`

## Reserved `/leyyo/` prefix

`HttpServer` refuses application routes under `/leyyo/` (below the context path) unless the
controller's FQN starts with `leyyo.` (2026-11-08). Open points:

- `@leyyo/core` does not stop an application from taking the `leyyo` FQN scope:
  `defineFqnScope('leyyo.x')`, `@Fqn('leyyo.x.Y')` and `setFqn` accept any valid FQN, so the owner
  check only holds by convention. Core should refuse `leyyo.` FQNs outside Leyyo's packages (e.g.
  only for packages registered with `packageGuard` under `@leyyo/`); to do in leyyo/common-mono.
- leyyo/scheduler-mono: `SchedulerController` (`@HttpApi('/leyyo/scheduler')`) has no FQN, so the
  server now refuses it; it needs `@Fqn('leyyo.scheduler.SchedulerController')`.
- Not covered: routes a package hands to the provider directly (`server.addRoute`, as
  leyyo/doc-mono's OpenAPI documents do) and protocol upgrades (`addUpgrade`) skip the check;
  their paths come from the application's options.
