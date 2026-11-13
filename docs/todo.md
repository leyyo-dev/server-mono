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

## `@Render` (moved 2026-11-13)

- [18][low] Grow `@Render` of `@leyyo/server-render` (built 2026-11-13: `{ data }` after
  `@Output`, the error page of the route or of `httpRender.configure`, `{ error }` with the status;
  the call's texts, context fields marked `render` and the application through the helpers of
  `@leyyo/template`):
  - the CSRF token of `@leyyo/caller-csrf` for pages with forms; the name of the user (the
    authentication of leyyo/security-mono is ready);
  - a template picked by the answer, as `fileName` of `@Download`;
  - a template per status or per error name (`404`, `RecordNotFoundError`);
  - a redirect (`@Redirect`) and static files, which the page of leyyo/doc-mono's todo [4]
    needs too.
