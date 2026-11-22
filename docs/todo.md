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

# Route checks at startup (user, 2026-11-15)

Every check runs once, as the route table is built; nothing is added to a call. A problem never
stops the application (the developer-problem rule of the global rules): it is a developer warning
at startup, also written to `.TODO.md` on a developer machine.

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
- [30][mid] **A redirect to a URL with characters above U+00FF answers 500** (`redirect.ts` near
  43: `CONTROL_OR_SPACE` lets them through, nothing encodes them, Node refuses the `Location`
  header); encode them (audit 3, 2.6). The throwing upgrade handler was fixed 2026-11-18.

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [32][mid] The example of `workspaces/base/README.md` writes `@Field('integer')`; use
  `leyyo.core.Integer`.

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
- [36][mid] Add a **CloudEvents binding**: `ce-*` headers and the JSON envelope mapped to Leyyo's
  messages (`id` and the correlation id, `dataschema` and the data version, `source` and `type` and
  the topic), so event triggers (Eventarc, Event Grid, Knative) run through the handler pipeline of
  a broker message.

## From the SDK list (user, 2026-11-18)

- [37][mid] Check the **signatures of incoming webhooks** before the handler: a route decorator and
  a check over the raw body for the Standard Webhooks spec (`webhook-id`, `webhook-timestamp`,
  `webhook-signature`; Svix, Resend, ...) and the own schemes of Stripe, GitHub, Slack and
  Shopify; the secret from config, a time window against replays, the id kept for idempotency; a
  bad signature never reaches the handler. leyyo/payment-mono needs it.

# From the NestJS comparison (user, 2026-11-22)

- [39][mid] Make the rest of the body and path handling the same on every provider (with [26]):
  Fastify has no parser for vendor `+json` (allowed by `media-version.ts`) or XML, so they arrive as
  bytes, while node and Express parse them (`fastify.ts` near 147); `__proto__` in a JSON body is a
  400 on Fastify and an own key on node and Express; `:name.ext` is one parameter `name.ext` in the
  own router but `name` plus `.ext` in Express (path-to-regexp 8). Add them to the shared suite.
- [40][mid] Support the `Idempotency-Key` header (IETF draft): a route option that stores the first
  answer per key and caller for a time, answers a repeat with it, and refuses a repeat with another
  body (422) or one still running (409).
- [41][low] Close the smaller HTTP gaps against Nest: wildcard and regex path parameters, URI and
  header versioning next to the media type (`media-version.ts`), uploads written to disk instead of
  memory (`body.ts` near 287), and a check of an upload's type by its first bytes, not the client's
  MIME type (`server.ts` near 935). The raw body for webhooks is [37].
