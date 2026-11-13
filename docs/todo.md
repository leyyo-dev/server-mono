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
  `@Output`, a template picked by the answer, error pages by name or status, the error page of the
  route or of `httpRender.configure`, `{ error }` with the status, no page on a redirect of
  `@Redirect`; the call's texts, context fields marked `render` and the application through the
  helpers of `@leyyo/template`). Left, each waiting for a decision:
  - the CSRF token of `@leyyo/caller-csrf` for pages with forms. Open: a plain HTML form cannot
    send the `Csrf-Token` header that `@CallerCsrf()` reads; should caller-csrf also read the token
    from a form field (which name), and does the page get it from `@leyyo/server-render` (an
    optional peer on caller-csrf) or from a hook of `@leyyo/template` (`{{#csrf}}`)?
  - the name of the user. Open: which claim of `AUTH_CLAIMS` is the name (`name`,
    `preferred_username`, `sub`), and is it a helper of `@leyyo/template` (`{{#user}}name{{/user}}`)
    or data of the page; a user's name is PII, which the `context` helper refuses today.
  - static files (styles, images, scripts of the pages; which the pages of leyyo/doc-mono need too).
    Open: in `@leyyo/server` or here; a folder of `dist/assets` in layers like the templates or
    any folder; served by Leyyo for every provider or by the framework's own (`express.static`,
    `@fastify/static`); caching (`ETag`, `Cache-Control`, hashed names) and ranges.
