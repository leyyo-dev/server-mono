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

# Signed URLs (user, 2026-11-15)

- [20][hot] Add signed URLs of the application's own routes, like Laravel's `signedRoute` and
  `temporarySignedRoute`: a link with a signature (and an expiry) that the server accepts without
  a token, for email verification, password reset and unsubscribe links.
  - A builder makes the link from a route and its params; a check (`@Signed`, a `defineCheck`)
    refuses a missing, wrong or expired signature with its own error classes.
  - The signature covers the path and the query; the keys come from the data protection area
    (leyyo/common-mono `docs/todo.md` [49]) so they rotate.

# Route matching (user, 2026-11-15)

- [21][hot] Match routes by specificity, never by the order they were added, the same on every
  provider: compared part by part from the left, a fixed part wins over a `:param` at the same
  place (`GET /categories/all` before `GET /categories/:category`, whichever was written first).
  - Today the own router (`workspaces/base/src/server/router.ts`, for `node:http` and the function
    platforms) and Express take the first route that matches, in the order added, while Fastify
    (find-my-way) lets the fixed part win: one application answers differently per provider.
  - The own router keeps its routes sorted by specificity; the Express provider adds them to
    Express in that order, since Leyyo adds them.
  - What no order can resolve is a developer warning at startup, naming both handlers, never a
    stop (the warnings of [22]): two routes of one method and one shape (`GET /categories/:id` and
    `GET /categories/:slug`), and the same route twice (a trailing `/` ignored); the handler no
    request reaches is closed like a route of [22].
  - Documents say that a fixed part is never a value of the parameter at its place (no category
    named `all` through that route).
  - As in Spring MVC and ASP.NET Core; NestJS on Express only warns in its documents.

# Route checks at startup (user, 2026-11-15)

Every check runs once, as the route table is built; nothing is added to a call. A problem never
stops the application (the developer-problem rule of the global rules): it is a developer warning
at startup, also written to `.TODO.md` on a developer machine.

- [22][hot] Close the routes that cannot work: such a route answers every call with a developer
  error (500) explaining the problem, the other routes run as usual.
  - A `:param` of the path with no path field in the input, or a path field with no `:param`
    (`:categoryId` and a field `id`): the value would come as `undefined`.
  - One parameter name twice in a path (`/users/:id/orders/:id`).
  - Body fields in the input of a `GET`, `HEAD` or `DELETE`: `fetch` sends no body with `GET` and
    proxies drop it.
  - A status 204 with an answer type: a 204 has no body, the value would be lost.
  - A route no request reaches ([21]), a route behind a catch-all.
- [23][hot] Warn about a route with neither security nor an explicit `@Public`: on a developer
  machine a warning; on a server the route is closed like those of [22] by default, a setting
  turning it into a warning only. What security means is the IAM design's
  (`~/.claude/notes/leyyo-iam.md`); this only checks that a route says something.
- [24][mid] Warn, the route running as usual: a handler answering an entity instead of a DTO
  (internal fields may leak), a `GET` answering a plain array instead of `{ items, pagination }`
  (the `pag` rules), both on the types of the type reflection (leyyo/common-mono [62]); paths
  against the naming rules (`nam.6`: lowercase kebab-case parts, a plural resource first, no verbs
  such as `/getUsers`), a prefix written twice (`/api/api/...`), two paths that differ only in
  case.
- [25][mid] Answer 405 with an `Allow` header when the path has routes but none for the method
  (today 404), answer `HEAD` for every `GET` route without a body, and `OPTIONS` with `Allow`
  outside CORS preflights (today only static files take `HEAD`, only CORS takes `OPTIONS`).

# Legacy routes and silencing warnings (user, 2026-11-15)

- [26][mid] Make case sensitivity the same on every provider and let legacy APIs be imitated.
  - Today the own router and Fastify match case-sensitively, Express does not (its default): `/Users`
    works on Express and is a 404 on Fastify.
  - The default is case-sensitive everywhere (RFC 3986, Spring, Fastify); Express is given
    `caseSensitive: true`.
  - A controller or the application can ask for case-insensitive matching, to imitate an old .NET
    API (`@Controller('/api/Users', { caseInsensitive: true })`); the naming and case warnings of
    [24] are then silent for it.
  - The route warnings of [21]–[24] are `DeveloperWarning`s with dot-case keys
    (`leyyo.server.route.naming`, `leyyo.server.route.unsecured`, ...), so `@Suppress` of the
    core silences them on a controller or a handler, with a reason:
    `@Suppress('leyyo.server.route.naming', 'paths of the old .NET API')` (leyyo/common-mono [63]).
    Leyyo forbids nothing here; it warns, and every warning has a way out.

# From the audit (user, 2026-11-16)

- [27][mid] Give **the request an abort signal** that fires when the client disconnects, so a
  handler (and a GraphQL query over HTTP, `GRAPHQL_SIGNAL` of leyyo/graphql-mono) can stop work
  nobody waits for; today only a finished answer or a multipart stream's `return()` ends it.

## From the notes (user, 2026-11-17)

- [28][low] Let the GCP functions take the trace through `@leyyo/app-otel` / the core propagation
  instead of parsing `traceparent` themselves (`workspaces/gcp/src/functions.ts`, y:inf).
- [29][low] Find why `[1.1.32]` (an unreadable path) hung once; no cause known (deep audit, stage
  7).
- [30][mid] **A throwing upgrade handler ends the process**: `found.handle(request, socket, head)`
  in `base/src/server/provider.ts` near 615 has no try/catch. And a redirect to a URL with
  characters above U+00FF answers 500 (`redirect.ts` near 43: `CONTROL_OR_SPACE` lets them through,
  nothing encodes them, Node refuses the `Location` header) (audit 3, 1.7, 2.6).

## From the NestJS comparison (user, 2026-11-17)

- [31][hot] **Check Node.js 26 on the function platforms**: Leyyo needs `>=26`, while managed
  runtimes (AWS Lambda, Azure Functions, Google Cloud Run functions) follow new Node.js versions
  months late. Find which runtime each provider (`workspaces/aws`, `azure`, `gcp`) can run on
  today, and write in its README what it needs (a container image, a custom runtime) until the
  managed one exists.

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [32][mid] The example of `workspaces/base/README.md` writes `@Field('integer')`; use
  `leyyo.core.Integer`.
- [33][mid] Reword [21] and [22]: two handlers of one method, path and version
  (`leyyo.http.duplicate-route`) and a `@Path` field without its `:param`
  (`leyyo.http.unknown-path-param`) already stop the start today; the plan changes them to closing
  only that route.

## Platforms and edge (user, 2026-11-18)

From the proposals in `docs/use-cases.md`.

- [34][low] Add the **platform catalog**: one list of platforms as data (name, kind, support, the
  package, the variable that shows it, the reason when unsupported), read by the READMEs, the site,
  portal's package catalog and the CLI. `@leyyo/platform` with a subpath per container platform
  (`@leyyo/platform/fly`), each only `config.preset` calls for the platform's proxy headers and
  settings, every platform name in `keywords`; it replaces [4], [12]-[14]. At start a platform seen
  by its own variable (`FLY_APP_NAME`) without its preset gives a developer warning; `leyyo doctor`
  checks the same and `leyyo new --platform fly` writes the preset (leyyo/cli-mono).
- [35][low] Add `@leyyo/server-fetch`: a provider from a standard `Request` to a Leyyo call and its
  answer to a `Response`, passing `serverSuite`; [2], [3] and [7]-[9] become thin wrappers over it.
- [36][low] Add a **CloudEvents binding**: `ce-*` headers and the JSON envelope mapped to Leyyo's
  messages (`id` and the correlation id, `dataschema` and the data version, `source` and `type` and
  the topic), so event triggers (Eventarc, Event Grid, Knative) run through the handler pipeline of
  a broker message.

## From the SDK list (user, 2026-11-18)

- [37][mid] Check the **signatures of incoming webhooks** before the handler: a route decorator and
  a check over the raw body for the Standard Webhooks spec (`webhook-id`, `webhook-timestamp`,
  `webhook-signature`; Svix, Resend, ...) and the own schemes of Stripe, GitHub, Slack and
  Shopify; the secret from config, a time window against replays, the id kept for idempotency; a
  bad signature never reaches the handler. leyyo/payment-mono needs it.
