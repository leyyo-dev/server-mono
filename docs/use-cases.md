# Use cases

The reasons behind the features of the HTTP server (`@leyyo/server` and its providers), written
down so the examples, the tutorials and the getting-started guide (Phase 6 of leyyo/common-mono's
`docs/todo.md`) can tell the story behind each API. One section per feature: the situation, what
NestJS does, what Leyyo offers and why it is shaped this way. Items of `docs/todo.md` of leyyo/common-mono are marked
as planned.

## The same application on Express, Fastify, `node:http` and functions

**Situation.** A team starts a service on Express, moves the hot one to Fastify a year later, and
runs a third as a Lambda function. Each move turns up small differences: how a body is limited,
how a route is matched, which headers an error carries, what a malformed request gets.

**In NestJS.** Nest runs on `@nestjs/platform-express` or `@nestjs/platform-fastify`, and the
adapter shows through: Express middleware does not run on Fastify, body parsing and its limits are
the framework's, `@Res()` hands out the framework's own object. A function needs a wrapper around
the Express app (`@codegenie/serverless-express`, formerly `@vendia/serverless-express`), and
`@nestjs/azure-func-http` is no longer kept up.

**What Leyyo offers.** The routes, the input pipeline, the errors and the answers belong to
`@leyyo/server`; a provider only takes requests and writes answers. Choosing a platform is one
line of the entry module:

```ts
// A container
FastifyProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();
// or ExpressProvider.create() / NodeHttpProvider.create(), with the same .http(...)

// AWS Lambda
AwsLambdaProvider.create().http({ contextPath: 'orders-api' }).attach();
export const handler = AwsLambdaProvider.handler();
```

**What it brings.**

- Every provider runs the shared tests of `@leyyo/server-testing` (`serverSuite`), so "the same"
  is checked, not hoped for: bodies, limits, errors, CORS, streams, static files.
- Routes match by specificity on every provider, a fixed part before a `:param`, never by the
  order they were added (see "Routes matched by specificity on every provider").
- Body parsing is Leyyo's (`readBody`), so no Express body parser and no Fastify plugin decide the
  limits; Fastify's `bodyLimit` is overridden by `bodyLimitBytes`.
- An error the framework raises itself (Express on a bad percent-encoding) gets Leyyo's error
  answer, never the framework's HTML page with a stack.
- A body a framework parses before Leyyo sees it still gets Leyyo's answers. The Functions
  Framework of Cloud Run functions refuses broken JSON, a top-level JSON value (`42`) and an
  unknown charset or content encoding with Express's HTML error page, which carries a stack trace
  with the server's paths; on `GoogleFunctionsProvider` every such body reaches Leyyo: broken
  JSON is 400 `InvalidBodyError`, a top-level value is accepted, an unknown charset or encoding is
  read by Leyyo, and a body the framework read but could not keep (a broken gzip body) is 400
  `InvalidBodyError`.
- The framework is installed by its provider only and re-exported from it
  (`import { express } from '@leyyo/server-express'`), so its version is never a second decision.

**Why it is shaped this way.** A framework is a way to take requests, not a programming model.
Keeping the model in one package is what makes moving between Express, Fastify and the clouds a
change of one line.

**server-u43** server-t160, server-t164, server-t335

**server-e339** server-t336, server-t337

## A server without a framework: `@leyyo/server-node`

**Situation.** A small service in a container (Cloud Run, Azure Container Apps, App Runner,
Fargate) should start fast and carry as few dependencies as possible.

**In NestJS.** Nest always runs on Express or Fastify; there is no adapter for `node:http` alone.

**What Leyyo offers.** `NodeHttpProvider` serves the routes on Node's own HTTP server, with
Leyyo's router (`HttpRouter`) and body reader.

```ts
NodeHttpProvider.create()
  .node({ keepAliveTimeoutMs: 65_000 })
  .http({ port: 8040, contextPath: 'orders-api' })
  .attach();
```

**What it brings.**

- No framework to install, patch or audit; the smallest footprint and the fastest start.
- The same answers as on Express and Fastify, since the shared suite runs on it too.

**server-u44**

## Lambda, Azure Functions and Cloud Run functions without an adapter

**Situation.** A team runs some endpoints as functions: an API Gateway in front of Lambda, a
function URL, an Application Load Balancer, an Azure HTTP function, a Cloud Run function. Each
platform hands over the request in its own event shape and wants the answer in that shape.

**In NestJS.** The usual way is to boot Nest on Express and wrap it with serverless-express, which
turns the event into a fake Node request and back. The app is booted inside the handler by hand,
cold starts included, and the event's request id does not reach the logs on its own.

**What Leyyo offers.** One provider per cloud answers the platform's event directly through the
same pipeline: `AwsLambdaProvider` (REST APIs with payload 1.0, HTTP APIs and function URLs with
payload 2.0, ALB events), `AzureFunctionsProvider` (the v4 model, one function for every path) and
`GoogleFunctionsProvider` (Cloud Run functions through the Functions Framework).

```ts
AzureFunctionsProvider.create().http({ contextPath: 'orders-api' }).attach();
AzureFunctionsProvider.register(); // 'leyyo-http', anonymous; or register('name', { authLevel })
```

**What it brings.**

- The first call starts the application (config, bootstrap, routes); later calls reuse it.
- The application's assets (`types.json`, texts, static files) are found next to the entry module
  (the module that calls `handler()` or `register()`), not next to the main script, which is the
  platform's own runtime on a function; a built function needs no `packageAssets.useAppDir(...)`
  call (2026-12-19; on the fetch, Hono and Elysia providers too).
- A request without a correlation header takes the platform's id: the Lambda request id, the
  Azure invocation id, the Cloud Trace id or the execution id on GCP (each can be turned off,
  e.g. `.lambda({ correlateRequestId: false })`).
  On GCP the tracer of the application names the trace id first (`tracing.idsOf`), whatever format
  its propagators read; `traceparent` and `X-Cloud-Trace-Context` are read by the provider only
  when it names none (server-t653).
- `faasCall.invocationId` and `faasCall.isColdStart` are in the context of every call.
- Cookies, base64 bodies, multipart forms and binary answers follow each platform's rules (one
  `Set-Cookie` per cookie where the platform allows it), so the handler never knows.

**Why it is shaped this way.** A function cannot send an answer in parts, so a streamed answer is
read to its end within `requestTimeoutMs`; an endless `@EventStream` route answers 504
`StreamBufferTimeoutError` there instead of hanging, and is warned of at mount
(`leyyo.http.event.stream.buffered`). Lambda ends an environment without a signal, so shutdown
hooks are not guaranteed there. The entry module is taken from the stack when the handler is
asked for (V8's structured frames, which source maps do not rewrite) instead of an argument such
as `handler(import.meta.url)`: the entry module stays two lines, and an application that builds
its handler elsewhere still says its folder with `packageAssets.useAppDir(...)`. Leyyo needs Node.js 24, which Lambda (`nodejs24.x`), Azure
Functions (not on the Linux Consumption plan) and Cloud Run functions (`nodejs24`) run as
generally available (2026-11-25); the README of each provider says how. A function that
starts on an older Node.js warns `leyyo.server.platform.node` with the platform and its version
(`nodeRuntime`), instead of failing later in a way that is hard to trace.

**server-u45** server-t74, server-t75, server-t78, server-t79, server-t271, server-t272, server-t180, server-t645, server-t646, server-t647, server-t648, server-t649, server-t650, server-t651, server-t652, server-t653

**server-e287** server-t76, server-t77, server-t206

**server-d288** server-t207, server-t248, server-t249

## Tests that answer requests without a network

**Situation.** A team wants hundreds of route tests that run in milliseconds: no port, no socket,
no flaky "address in use".

**In NestJS.** Tests usually call supertest on `app.getHttpServer()`, which still listens on an
ephemeral port. Fastify's `inject` (light-my-request) avoids the socket, but only on the Fastify
adapter.

**What Leyyo offers.** `MemoryHttpProvider` answers requests through the same routes, input
pipeline and answers as a real server; `httpServer.dispatch(request)` does the same inside a
running service (for the entries of a bulk request).

```ts
const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
httpServer.mount({ controllers: [OrderController] });
const reply = await memory.inject({ method: 'GET', path: '/orders-api/orders/7' });
assert.equal(reply.status, 200);
```

**What it brings.**

- Fast tests independent of the provider the service runs on in production.
- `HttpServerHost` mounts only the controllers of the application it runs in, from its
  container, so a test application with its own `classes` serves only its controllers, and the
  overrides of its container reach the routes; `httpServer.mount({ container })` does the same
  by hand.
- A provider author gets a ready test suite, `serverSuite`, instead of writing one.

**server-u46** server-t163, server-t164, server-t181, server-t333, server-t423

**server-d289** server-t165

**server-d365** server-t349, server-t350 — Signing a webhook in a test over other bytes than the request carries: give `inject` the `rawBody` you signed, or sign the JSON of the `body`.

## Paths that cannot slip past a gateway rule

**Situation.** A gateway in front denies `/orders-api/leyyo/metrics` to the outside. A client asks
for `/orders-api/x/%2e%2e/leyyo/metrics`.

**In NestJS.** What happens depends on the adapter: `node:http` resolves the dot segments, Express
and Fastify do not, so a rule of the gateway may match a path the service then reads otherwise.

**What Leyyo offers.** Every provider checks the target of a request the same way before its route
is looked up (`requestTarget`): an empty segment (`//`), a backslash or a dot segment (`.`, `..`,
also as `%2e`) is answered with 400 `InvalidPathError`, protocol upgrades included.

**What it brings.**

- One reading of a path everywhere, so the gateway and the service agree on what was asked.
- The reserved `/leyyo/` area (probes, metrics, hooks) cannot be reached by a detour; an
  application route there is refused at startup (`leyyo.http.reserved-path`, decided 2026-11-08).

**server-u47** server-t191, server-t224, server-t225

**server-e290** server-t166, server-t186, server-t187

**server-d291** server-t185, server-t188, server-t189, server-t190

## Bodies and uploads within limits, refused cleanly

**Situation.** A client posts a 200 MB JSON body or a multipart form with ten thousand parts.

**In NestJS.** Limits are set per adapter: body-parser's `limit` on Express, `bodyLimit` on
Fastify, multer's limits for files. They are counted differently, and a refused body left unread
can make the client see a connection reset instead of the 413.

**What Leyyo offers.** One reader with the same limits on every provider: `bodyLimitBytes` for
JSON and url-encoded forms, `uploadLimitBytes` for multipart forms (files and fields together, at
most 1000 parts). A route without an `@Upload` field reads a form within `bodyLimitBytes` only.

**What it brings.**

- 413 `BodyTooLargeError` or `UploadTooLargeError` and 400 `InvalidBodyError` on every provider.
- The rest of a refused body is read and dropped (at most `BODY_DRAIN_LIMIT_BYTES`, 8 MiB), so a
  client still sending gets the 413, not `ECONNRESET`; past that the socket is closed, so nobody
  keeps the server reading.
- Form fields are always own properties: a field named `__proto__` never reaches a prototype.

**server-u48** server-t154, server-t220, server-t221, server-t227, server-t80

**server-e292** server-t222, server-t223, server-t226

**server-d369** server-t367, server-t368 — Posting `null`, an array, text, a number or a boolean to a route that takes a DTO: one 422 `ValidationError` at `$` (the body must be an object), never read as `{}` (which an all-optional DTO would take) and never one error per required field. No body at all is an empty object.

## Timeouts against slow clients, and a shutdown that drains

**Situation.** A client sends one byte every few seconds (slowloris). A load balancer reuses idle
connections that the server has just closed. A rollout stops a pod while server-sent event streams
and WebSockets are open.

**In NestJS.** Node's defaults apply unless the team sets them on `app.getHttpServer()`; Node's
5-second keep-alive is shorter than a load balancer's 60-second idle timeout, which ends in random
502s. `enableShutdownHooks` closes the server, but an endless stream keeps the process alive.

**What Leyyo offers.** The providers on `node:http` share `requestTimeoutMs` (300 s),
`headersTimeoutMs` (60 s) and `keepAliveTimeoutMs` (72 s, longer than a load balancer's idle
timeout). `drainTimeoutMs` (10 s) bounds a shutdown: `close` waits that long for running requests,
then stops open streams (`return()` of the handler's iterator) and closes every connection,
upgraded sockets included.

**What it brings.**

- Safe defaults without a line of setup, overridable per provider.
- A rollout that ends on time, whatever streams were open.
- A failure of the listening socket (`EMFILE`) is logged and the server goes on, never an
  uncaught error that ends the process.

**server-u49**

**server-e374** server-t372, server-t373 — A request in flight on a keep-alive connection when the shutdown starts: it finishes, its answer carries `Connection: close` and the connection closes right after it, so the shutdown ends with the last answer instead of waiting the whole `drainTimeoutMs`. The drain hook gives `close` its time limit, and the drain ends a margin before it (a tenth, at most a second), so a drain that uses all its time never fails the hook.

## Streams with back pressure: NDJSON and server-sent events

**Situation.** An export endpoint sends a million rows; a dashboard follows events live and must
resume after a reconnect.

**In NestJS.** `@Sse()` takes an Observable of message events. There is no NDJSON, no back
pressure (the Observable pushes whatever the socket can take), no keep-alive comment and no help
with `Last-Event-ID`.

**What Leyyo offers.** A handler that returns an async iterable streams its items, each through
the output pipeline: NDJSON by default, server-sent events when the client asks for them. A route
marked `@EventStream` of `@leyyo/common-http` always answers events, with ids a client sends back
in `Last-Event-ID`, an event name, `retry:` and a keep-alive comment after `keepAliveMs` (15 s).

```ts
@Get('/events')
@Output(OrderEventDto)
@EventStream({ id: 'seq' })
async *events(input: SinceDto): AsyncIterable<OrderEventDto> { ... }
```

**What it brings.**

- The producer is asked for the next item only when the socket has room, so nothing is buffered
  without end; a client that stops reading is cut after `streamWriteStallMs` (60 s).
- A client that goes away stops the handler's stream at once, also while the stream waits for
  its next item (an SSE feed between events), so no handler is held until its next event.
- A failure ends an SSE stream with an `event: error` holding the public error.

**server-u50** server-t229, server-t233, server-t334

**server-e293** server-t232, server-t234, server-t235

**server-d294** server-t205

## One error body, filters, and RFC 9457 when asked

**Situation.** Every service must answer errors the same way, a front end looks errors up by
name, and one partner insists on `application/problem+json`.

**In NestJS.** Built-in exceptions answer `{ statusCode, message, error }`; anything else is an
exception filter written by hand. Problem details come from a community package
(nestjs-problem-details), and translated messages from nestjs-i18n plus a filter.

**What Leyyo offers.** Every error answers `ErrorResponse` of `@leyyo/core` (`name`, `message` in
the caller's language, `params`, `items`, `time`, `correlation`, `services`), with the error's name
as the status text. Error filters change the answer for a route, a controller or the application;
`problemJsonFilter` is one of them.

```ts
httpErrorFilters.add(problemJsonFilter);

const lockedAs423: HttpErrorFilter = ({ error, standard }) =>
  error instanceof OrderLockedError ? { ...standard, status: 423 } : undefined;

@Controller()
@ErrorFilter(lockedAs423)
class OrderController extends OrderApi { ... }
```

**What it brings.**

- A 5xx answers `leyyo.core.InternalError` with no details; nothing internal leaks.
- Messages in the call's language with `Content-Language` and `Vary: Accept-Language`, once the
  application sets its error texts (`errorI18n.use(...)`).
- Filters are synchronous and run in the call's context; one that throws is logged and skipped,
  so an error answer never fails twice.

**Why it is shaped this way.** Error filters are HTTP only (decided 2026-11-11): a broker reply,
gRPC and GraphQL keep their own answers. The error event of a server-sent event stream asks the
filters too (server-315), knowing it is a stream event: only the body of their answer is sent, since
the stream's status and headers are gone already.

**server-u51** server-t153, server-t172, server-t175, server-t135, server-t138, server-t140, server-t145

**server-e295** server-t137, server-t142, server-t324

**server-d394** server-t376 — An error filter that answers `{ ...standard, status: 423 }` for a 409 error: the body keeps the standard answer, and its `status` is changed to 423 with the HTTP status (it said 409 before, 2026-11-27); a filter that writes a body of its own (text, problem JSON, an object with another `status`) sends it as it is, so such a filter writes the status it answers into that body itself.

## Redirects that never lead away, and downloads

**Situation.** After a form is posted the browser should go to the new order; a login page takes
`?next=` from the query. An attacker sets `next=//evil.example`.

**In NestJS.** `@Redirect()` and `res.redirect()` send whatever address they are given; guarding
against an open redirect is the team's job.

**What Leyyo offers.** `@Redirect(...)` (or `httpRedirect.to(ctx, ...)`) sends the call elsewhere
after the handler, with an address fixed or made from the result. Only a path of this site goes;
another site needs `{ isExternal: true }`.

```ts
@Post('/orders')
@Output(OrderDto)
@Redirect((r: OrderDto) => `/orders/${r.id}`) // 303 after POST, 302 after GET
create(input: NewOrderDto): Promise<OrderDto> { ... }
```

**What it brings.**

- `//host`, and addresses with control characters or whitespace that browsers drop (`/\t/host`),
  are refused as developer errors (`leyyo.http.redirect.invalid-location`).
- `@Download(...)` names a file fixed or from the result, with non-ASCII names as `filename*`.

**server-u52** server-t194, server-t195, server-t211, server-t212

**server-e296** server-t196

**server-d297** server-t213, server-t214

## Static files served by Leyyo, on functions too

**Situation.** A service with a few pages serves its styles, scripts and images, and the same
service also runs as a function.

**In NestJS.** `@nestjs/serve-static` uses `express.static` or `@fastify/static`, so caching,
ranges and hidden files follow the adapter; on a function they go through the serverless wrapper.

**What Leyyo offers.** `httpStatic.serve(path, options)` answers files of the assets, found in
layers (the application's `dist/assets/public` over the packages'), the same on every provider
(decided 2026-11-13).

```ts
httpStatic.serve('/static'); // GET /static/app.css answers dist/assets/public/app.css
httpStatic.serve('/docs-static', { folder: 'docs', cacheControl: 'no-cache', hashedNames: false });
```

**What it brings.**

- A strong `ETag`, `Last-Modified` and 304; hashed names (`app.3f2a9c.js`) get
  `immutable` for a year.
- `Range` answers 206, or 416 `FileRangeError`; files are streamed, never read whole.
- No folder listing, no hidden files (`.env`), no path or link that leaves the folder; a wrong or
  overlapping path stops the start.

**server-u53** server-t215, server-t218, server-t219

**server-e298** server-t217

**server-d299** server-t216

## Pages from templates, with error pages by name (`@leyyo/server-render`)

**Situation.** An admin area renders a few HTML pages next to the JSON API, with a page for "not
found" and another for everything else.

**In NestJS.** `@Render()` with an Express view engine works well. Error pages are an exception
filter written by hand, and a form that shows itself again with its errors is up to the team.

**What Leyyo offers.** `@Render(template, options)` answers the DTO the API would send as JSON
through a template of `@leyyo/template`; error pages are picked by the error's name, the classes it
extends, then the status.

```ts
httpRender.configure({ error: 'error' });

@Get('/:orderId')
@Output(OrderDto)
@Render('order-detail', { errors: { RecordNotFoundError: 'not-found', 500: 'oops' } })
detail(input: OrderIdDto): Promise<OrderDto> { ... }
```

**What it brings.**

- A missing or ambiguous template engine stops the start (`leyyo.http.render.no-engine`).
- Without an error page, a plain escaped page answers: no style, no script, no stack.
- With `@Redirect` returning `undefined`, a posted form renders itself again with its errors;
  the CSRF token of `@leyyo/caller-csrf` goes into its `_csrf` field (decided 2026-11-13).

**server-u54** server-t273, server-t274, server-t284, server-t286

**server-e300** server-t275, server-t279, caller-t87

**server-d301** server-t276, server-t277, server-t278, server-t285

## Routes turned off for maintenance from the hub

**Situation.** A partner's system is down for an hour, and the routes that depend on it should
answer "under maintenance, back at 14:00" instead of failing one by one.

**In NestJS.** Nothing is built in; teams write a guard that reads a flag from a database or a
feature-flag service.

**What Leyyo offers.** With `SERVER_MAINTENANCE_CAN_SWITCH_FROM_HUB=true`, the central application
turns routes off through the hub, by controller FQN, method, path, service and pod. A route that is
off answers 503 `RouteMaintenanceError` with `reason`, `until` and `Retry-After`;
`httpMaintenance.find(route)` tells whether a route is off.

**What it brings.**

- No deployment to switch routes off, and no code in the handlers.
- Leyyo's own routes (probes, metrics) are never turned off.
- Commands come from outside, so they are bounded: at most 1,000 kept, expired ones dropped, a
  page over 64 KiB refused.

**server-u55** server-t241, server-t242, server-t243, server-t246

**server-e302** server-t244, server-t245, server-t280, server-t282

## Every route measured and reported, without code

**Situation.** Operations want request counts and durations per route, an access log when there is
no Ingress writing one, and a list of the endpoints each service really serves.

**In NestJS.** Metrics come from a community package (`@willsoto/nestjs-prometheus`) plus an
interceptor, the access log from nestjs-pino; nothing reports endpoints.

**What Leyyo offers.** `http_server_requests_total{method, route, status}` and
`http_server_request_duration_seconds{method, route}`, with the route template as the label, once
`@leyyo/app-infra` plugs in its Prometheus registry. `SERVER_SHOULD_LOG_ACCESS=true` writes one
line per request. Every route is reported on the hub as a call endpoint when mounted and at its
first call. A hub attached after the mount reads the mounted routes from the server, so
the order of the startup code loses none; without a hub nothing is kept (2026-12-23).

**What it brings.**

- The same metric names in every service, from every provider.
- A map of which endpoints exist and which are really called.

**server-u56** server-t125, server-t126, server-t250, server-t253

**server-e303** server-t251, server-t252, server-t254

## Baggage only from trusted callers

**Situation.** Context fields travel between services in the W3C `baggage` header. A client
outside could set them too: a tenant, a role, a flag.

**In NestJS.** The OpenTelemetry SDK reads `baggage` from every request; trusting it is the
team's decision, usually not taken.

**What Leyyo offers.** Propagated context fields are read only from a service: a call with a
machine token (the one `@RequireM2m` accepts) once `@Authenticate` verified it; a user's token or
none is outside, whatever the network (common-1777). Trusting the network is an explicit setting
of its own (`.http({ isBaggageTrusted: true })` or `SERVER_IS_BAGGAGE_TRUSTED=true`, for a mesh
that admits only services); without one `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides
(none by default, `http` among them trusts every inbound transport whose calls run as `http`).
`traceparent` is read either way, so traces link.

**What it brings.**

- A public service cannot be told who the caller is by a header.
- Internal services keep their context across calls with one setting.

**server-u57** server-t182, server-t183, server-t184

## Lists answered as items and pagination

**Situation.** A front end pages through orders with `limit` and `offset`, and a client sends
`limit=100000` or a negative `offset`.

**What Leyyo offers.** A list route answers `{ items, pagination }`: the paging the call really
used (`limit`, `offset`, `total`), or an empty `pagination` for a list that is not paged. A value
out of range is corrected to the nearest allowed one, never refused with an error.

**Why.** The front end computes its ranges from what the backend used, so one contract serves
every list, and a wrong paging value never breaks a page.

**server-u58** server-t148, server-t152

**server-e304** server-t149

## A correlation id under the header the company uses

**Situation.** The gateway of a company writes the correlation id as `Trace-Ref`, not as Leyyo's
default header, and one internal service should take none from its callers.

**What Leyyo offers.** The header is renamed by config: it is read and written under the new name
only, and the default one is no longer read. `CORRELATION=off` reads and writes no header, while
error bodies still carry the id of the call.

**Why.** The id that ties the logs together must follow the infrastructure's naming, and turning
the header off must never take the id out of the error a user reports.

**server-u59** server-t167, server-t168, server-t151

## Routes matched by specificity on every provider (2026-11-18)

**Situation.** A Velo shop service has `GET /categories/all` and `GET /categories/:category`,
written in two files; on one provider `all` is a category, on another it is the list.

**In NestJS.** On Express the first route added wins, so the import order decides; Fastify's
router lets the fixed part win. Nest's documents warn about the order.

**What Leyyo offers.** Routes are matched part by part from the left, a fixed part winning over a
`:param` at the same place, the same on every provider: the own router (`node:http`, the function
platforms) keeps its routes sorted (`compareRoutePaths`), the Express provider hands them to
Express in that order at `listen`, Fastify's router does it on its own, and a trailing `/` is
ignored everywhere. What no order can resolve is a startup warning naming both handlers, never a
stop: the same route twice (`leyyo.server.route.duplicate`) and two routes of one method and one
shape (`/categories/:id` and `/categories/:slug`, `leyyo.server.route.ambiguous`); the second, which
no request reaches, is not mounted.

**What it brings.**

- One answer per path whatever the provider and the file order, as in Spring MVC and ASP.NET Core;
  the shared provider tests (`serverSuite`) check it with one table on every provider.
- A fixed part is never a value of the parameter at its place: no category named `all` through
  that route.

**Why it is shaped this way.** Specificity is what a reader of the routes expects, and only an
order Leyyo sets is the same on every framework. Two routes of one shape are a mistake no order
fixes, so they are named, not guessed.

**server-u60** server-t255, server-t256

**server-d305** server-t257, server-t258

## Route checks at startup (2026-11-18)

**Situation.** A route has `:categoryId` in its path and a field `id` in its input; a `GET` takes
body fields that `fetch` never sends; a 204 route declares an answer type; a route has neither
security nor `@Public`.

**In NestJS.** These run and fail at the first call, or never fail and quietly lose a value.

**What Leyyo offers.** Every check runs once while the route table is built and never stops the
application. A route that cannot work is closed: it answers a developer error (a hidden 500, the
problem in the log), the others run, and the problem is a `DeveloperWarning` naming the handler,
also written to `.TODO.md` on a developer machine: `leyyo.server.route.param.unknown` (a `@Path`
field without its `:param`, a stop before 2026-11-18), `.param.unread`, `.param.repeated`,
`.body.unsent`, `.output.dropped`. A route without security or `@Public`
(`leyyo.server.route.unsecured`) is closed in production and staging (`DEPLOY_ENV`, else
`NODE_ENV`) and a warning in every other environment; `SERVER_SHOULD_CLOSE_UNSECURED_ROUTES=false`
keeps it open there too. Leyyo's own controllers (`leyyo.` FQNs) are not checked. Security is a middleware tagged
`security` in the route's chain (`@leyyo/security`, `@Signed`), so this only checks that a route
says something. `@Suppress(key, reason)` on the controller or the handler silences a warning and
keeps the route open. A 204 route that takes an input but returns nothing says so with
`@Output('undefined')` and stays open.

**What it brings.**

- Mistakes found at startup, with the route and the fix named, not by a user.
- One broken route never takes the service down; a forgotten `@Public` or `@Authenticate` never
  ships an open route to production.

**Why it is shaped this way.** A developer problem fails the operation that hits it, never the
application (the developer-problem rule). Closing the route keeps the mistake visible (a 500 and a
warning) without hiding the rest of the service, and every warning has a way out for the case the
check cannot know.

**server-u61** server-t259, server-t261, server-t262

**server-e306** server-t260, server-t332

**server-d307** server-t156

## Route style warnings and legacy APIs (legacy paths 2026-11-27; style warnings planned, todo [24])

**Situation.** A team rewrites an old .NET API and must keep its paths (`/api/Users`, called as
`/api/users` and `/API/USERS` by old clients), while new routes should follow the house style.

**In NestJS.** Express matches case-insensitively by default, Fastify does not; the same
application answers otherwise on each, and nothing warns about style.

**What Leyyo offers.** Paths match case-sensitively on every provider; a controller that imitates
a legacy API says so, `@Controller({ isCaseInsensitive: true })`, or the whole server,
`.http({ isCaseInsensitive: true })`, with `isCaseInsensitive: false` keeping one controller
strict. Only the fixed parts ignore the case: a path parameter and the query keep theirs, the
handler sees the path as it came, and a fixed part still wins over a `:param`. 405 with `Allow`,
automatic `HEAD` and `OPTIONS` answer the same way. Planned: warnings for a handler answering an
entity instead of a DTO, a `GET` answering a plain array, paths against the naming rules and a
prefix written twice ([24]), each silenced on purpose with `@Suppress(key, reason)` of the core.

```ts
@Controller({ path: '/api/Users', isCaseInsensitive: true })
class LegacyUserController { ... }
```

**What it brings.**

- One answer on every provider: Express and Fastify, whose routers have no case option per route,
  are handed the path with the route's own spelling, and the shared `inputSuite` checks it.
- Leyyo forbids nothing here: the legacy case is a documented switch, not a framework default.

**server-u62** server-t377, server-t378

## Uploads in temp files instead of memory (2026-11-27)

**Situation.** A service takes scanned contracts of up to 200 MB; ten at once would hold 2 GB of
memory in a pod with a 1 GB limit. Most uploads are small avatars that are fine in memory.

**In NestJS.** multer keeps files in memory by default; `dest` or `diskStorage` on
`FileInterceptor` writes them to disk, and removing them after the request is the application's
job. The file's type is the client's word.

**What Leyyo offers.** `uploadStorage` of the server, or `@UploadStorage(...)` on a controller or
a route: `'memory'` (the default), `'temp'`, or a spill threshold `{ spillBytes }` (memory up to
that size, then a temp file, as Python's `SpooledTemporaryFile` and formidable). The folder is
`SERVER_UPLOAD_TEMP_DIR`, else `os.tmpdir()` (an `emptyDir` on Kubernetes, `/tmp` on Lambda). A
temp file has a random name and mode 0600, never the client's name; it is removed when the call
ends (also after an error, or when a streamed answer is stopped) unless the handler kept it with
`moveTo(path)`, a rename. The handler gets one shape, `UploadedFile`: `stream()`, `arrayBuffer()`,
`path` when on disk, `moveTo`.

```ts
@Post('/:contractId/scan')
@UploadStorage({ spillBytes: 1_048_576 })
async scan(input: ScanDto): Promise<void> {
  const file = input.document as UploadedFile;
  await file.moveTo(`/data/contracts/${input.contractId}.pdf`);
}
```

**What it brings.**

- Memory bounded by the threshold, whatever the size of the upload; the size limits still run on
  the stream, before anything is kept.
- No temp file outlives its call; what a crash left is removed at start (the files of a process
  that no longer runs, never those of a running one).
- A handler does not change when the storage does.

**Why it is shaped this way.** The storage is the server's concern, not the contract's: the
contract (`@Upload` of `@leyyo/common-http`) is shared with the clients, so the storage is a
decorator of `@leyyo/server`. A runtime without a disk (an edge runtime) refuses temp storage at
mount instead of quietly keeping files in memory (the product rule of capability flags).

**server-u392** server-t379, server-t380, server-t381, server-t383

**server-e393** server-t382, server-t384, server-t385

## Signed URLs (2026-11-18)

**Situation.** Velo's newsletter mails carry an unsubscribe link; its account mails a link to
verify an e-mail address and one to reset a password. The links must work without a token (the
customer is not signed in), the reset link only for a day, and nobody may change the address in
the link to unsubscribe someone else.

**In NestJS.** A community package (nestjs-url-generator) or an HMAC written by hand with one
secret from an environment variable, forever; expiry, canonical query order and key rotation are
left to the team.

**What Leyyo offers.** `signedRoutes.url(route, params, { ttlMs })` makes the link from a route of
a controller (the class and the method, or its name) and its params; `@Signed()` on the route
refuses a missing, wrong or expired signature before the input is read. The signature is an
HMAC-SHA256 of the path (context path included) and the query in canonical order, made with the
key ring of `@leyyo/protect` (`Protector.sign`), so its keys rotate and a leaked one is revoked.

```ts
@Fqn('velo.notification.NewsletterController')
@Controller({ path: '/newsletters' })
class NewsletterController {
  @Get('/:list/unsubscribe')
  @Signed() // the signature is the route's security: no token, no user
  @Input(UnsubscribeDto)
  unsubscribe(input: UnsubscribeDto): Promise<void> { ... }
}

const link = signedRoutes.url(
  [NewsletterController, 'unsubscribe'],
  { list: 'weekly', email: 'zofia.wojcik@mail.example' },
  { ttlMs: 30 * 86_400_000 }, // SERVER_SIGNED_URL_BASE_URL makes it absolute
);
```

**What it brings.**

- The path and the query stay readable; only `signature` is added (51 characters, 62 with an
  end). The end is inside the signature, so it cannot be moved.
- One class per failure, all 403: `UrlSignatureMissingError`, `UrlSignatureInvalidError` (changed,
  foreign, or its key unknown or revoked) and `UrlSignatureExpiredError`, which a page can answer
  with "send me a new link".
- The host is not signed: the same link holds behind any gateway that keeps the path.
- The route has no user: with `@leyyo/security` loaded it starts without `@Authenticate` (a
  `@leyyo/security` later than 2.0.48), and an application whose only closed routes are signed
  links is not told that a security layer is missing (`leyyo.core.security.none`). Where every
  route is authenticated (`pipeline.use(registry.get(Authenticate))`, or `@Authenticate()` on the
  controller), `@Public()` goes next to `@Signed()`: it drops that `@Authenticate`, never the
  signature check; without it the link from the email answers 401 (server-t708 to server-t711).
  With `@Signed()` on the controller, a method's `@Public()` does the same: the controller's
  signature check stays and no user is asked for (`@leyyo/core` 2.0.277 or later; server-t712,
  server-t713).

**Why it is shaped this way.** A MAC, not an encrypted token: the link must stay readable, and an
encrypted payload would repeat the path and query inside it. Expired is 403 like the others, not
410: the resource still exists, only this link's permission ended, and a 410 is cacheable by
default (RFC 9110 15.1). `@Signed` carries the `security` tag, so a signed route counts as secured
for the startup check of todo [23], and `secures-itself`, as `@VerifyWebhook`, `@PaymentWebhook`
and `@SmsReports` do: the signature is the credential, so no rule asks such a route for a user.
It does not drop an `@Authenticate` of the whole application by itself: only `@Public()` opens
what the application closed, so a route never loses a security rule without a line that says so.

**server-u63** server-t263, server-t264, server-t265, server-t266, server-t267, server-t708, server-t709, server-t710, server-t711, server-t712, server-t713

**server-e308** server-t268, server-t270

**server-d309** server-t269

## An abort signal when the client goes away (planned, todo [27])

**Situation.** A report query runs for 20 seconds; the user closed the tab after two.

**In NestJS.** Nothing is built in; a handler listens to the raw request's `close` event itself.

**What Leyyo plans.** The request gets an abort signal that fires when the client disconnects, so
a handler, and a GraphQL query over HTTP, stops work nobody waits for. Not available yet; today
only a finished answer or a stream's `return()` ends the work.

**server-u64**

## More providers (Koa, Hono, Elysia and Cloudflare Workers built 2026-12-16; the rest planned)

**Situation.** A team runs Koa middleware it does not want to rewrite, or deploys to Bun, Deno or
Cloudflare Workers with Hono or Elysia.

**What Leyyo offers.** `@leyyo/server-koa` (Koa's middleware first, Leyyo's router at its end,
on `node:http` like Express and Fastify), `@leyyo/server-hono` and `@leyyo/server-elysia` (a Hono
or Elysia application whose one route `*` hands the request to Leyyo's router, on
`FetchServerProvider` of `@leyyo/server-fetch`) and `@leyyo/server-cloudflare` (Workers: the peer
from `CF-Connecting-IP`, the ray id as the invocation and correlation id, deferred work to
`ctx.waitUntil`, tested on workerd through Miniflare). Each runs the same `serverSuite`, so an
application moves to it with one line.

- Leyyo's own router matches the routes on Koa, Hono and Elysia, so matching is the same on every
  provider without imitating it on another router (as Express needed).
- On Node.js, Hono and Elysia listen on `node:http` themselves (`HonoNodeProvider`,
  `ElysiaNodeProvider` of their `/node` entries): their middleware and hooks run first, Leyyo's
  router answers after them with the timeouts and drain of every Node.js provider. Their own
  Node.js servers (`@hono/node-server`, `@elysiajs/node`) are not used: they normalize the URL
  before Leyyo sees it, write the answer themselves and cannot drain on close.
- Planned: providers for Yandex, Alibaba, OCI, Vercel, Netlify, Tencent, Huawei, DigitalOcean,
  Scaleway and IBM; they wait for an account to test on.

**server-u65** server-t606, server-t607, server-t608, server-t609, server-t610, server-t611, server-t612, server-t613, server-t614, server-t615

## A controller that serves its whole contract, checked while it is typed

**Situation.** The orders service of the bike shop adds `cancel` to `OrdersApi`. The remote
client of the checkout service calls it the same day, but `OrdersController` was not touched:
the controller extends the contract, so it compiles, and the first call answers 500 with
`leyyo.http.not-implemented`. Another developer copies `@Post('/:orderId/cancel')` onto the
override with a typo in the path, and the route the clients call is gone.

**In NestJS.** A controller and its client share no contract class; the routes are written on the
controller, so nothing can be missing from it, and a client (`HttpService`, a generated SDK)
finds out at run time or in an end-to-end test. With an interface for the contract
(`implements OrdersApi`) TypeScript reports a missing method, but not a route that differs.

**What Leyyo offers.** `@leyyo/server` brings an editor entry (`"leyyo": { "editor" }`) that
`@leyyo/cli-ts` loads into VS Code and IntelliJ. It warns at the controller's name for every route
method of the contract it does not override (`leyyo.http.contract-method`), with a quick fix that
adds the method with the contract's signature and imports, a `// TODO` and a `DeveloperError`
body; and it warns at an override's own route decorators when they give another route than the
contract's (`leyyo.http.contract-route`), with a quick fix that removes them.

**What it brings.**

- A contract change shows up in the controller at once, not at the first call.
- The route stays where the clients and the API document read it: in the contract.
- No setup in the service: the check comes with the server package the service already has.

**server-u66** server-t127, server-t128, server-t130, server-t133

**server-e310** server-t129, server-t131, server-t132, server-t134

## Every platform by its name: the platform catalog (server-34)

**Situation.** A developer searches "leyyo fly.io", "leyyo railway" or "leyyo render". Most of
these platforms run a container that listens on `PORT`; Leyyo runs there today with
`@leyyo/server-node`, but nothing says so, and a platform without a package looks unsupported.

**In NestJS.** The docs have no list of platforms; answers live in blog posts and forum threads.
Hono, Astro and Nitro do better: a page per runtime or provider, and Nitro detects a provider from
its environment.

**What Leyyo would offer.**

- One list of platforms as data (name, kind, support, package, the variable that shows it), read
  by the READMEs, the site (a page per platform), the package catalog of portal and the CLI.
  Unsupported platforms stay in the list with the reason, so a search still finds an answer.
- `@leyyo/platform`: one small package, a subpath per platform (`@leyyo/platform/fly`), each only
  `config.preset` calls for the platform's proxy headers and settings, with every platform name in
  its `keywords`. It replaces a package per container platform ([4], [12]-[14]).
- At start, a platform recognized by its own variable (`FLY_APP_NAME`) without its preset gives a
  developer warning; `leyyo doctor` checks the same, and `leyyo new --platform fly` writes the
  preset and the platform's files.
- The start check comes with `@leyyo/server`, so it runs on every server package (Express,
  Fastify, Koa, Hono, Elysia, fetch, `node:http`), once per start. With the preset imported it
  warns until the deployment sets `CALLER_IP_TRUSTED_PROXIES` (no platform publishes its proxy's
  addresses, so no preset trusts one: until then the caller's address is the proxy's), and when
  `@leyyo/caller-ip`, the only reader of the preset's header, is not loaded.

**What it brings.**

- A developer finds the platform by its name, in the docs, on npm and in the CLI.
- One list, so the docs, the site and the CLI never disagree about what runs where.
- Container platforms cost a preset each, not a package to maintain.

**Why it is shaped this way.** A proxy header is trusted only when the request really came through
that proxy. The platform's variable says where the image runs, not who sent the request, so it only
warns; trusting the header stays an explicit choice, made by installing the preset.

**server-u67** server-t620, server-t621, server-t622, server-t623, server-t624, server-t625, server-t626, server-t683, server-t684, server-t685, server-t686, server-t687, server-t688, server-t689

## A fetch provider under the function platforms (planned, todo [35])

**Situation.** Hono, Elysia, Cloudflare Workers, Vercel and Netlify ([2], [3], [7]-[9]) all take a
standard `Request` and answer a `Response`. Written one by one, they would each repeat the same
translation.

**In NestJS.** Nest sits on Express or Fastify; fetch-based platforms need community adapters, one
per platform.

**What Leyyo would offer.** `@leyyo/server-fetch`: a provider that turns a `Request` into a Leyyo
call and its answer into a `Response`, passing the same `serverSuite`; the platforms above become
thin wrappers over it. Node.js 24 has `Request` and `Response` as globals, so it is useful on Node
before any other runtime.

**What it brings.**

- One translation instead of five, tested once.
- The edge platforms get closer, but only the HTTP part: see the next section.

**server-u68**

## Runtimes other than Node.js (supported since 2026-12-03)

**Situation.** Developers ask for Bun, Deno, Cloudflare Workers, Fastly or Akamai.

**In NestJS.** Nest runs on Node.js; on Bun it runs through Bun's Node.js compatibility, and an
edge runtime is not a target.

**What Leyyo offers.** The providers built on a standard `Request` serve the same controllers
where a platform hands a `Request` to a function:

| Package                    | Where                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| `@leyyo/server-fetch`      | Bun (`Bun.serve`), Deno (`Deno.serve`), Cloudflare Workers, Vercel and Netlify functions         |
| `@leyyo/server-hono`       | the same through a Hono application; on Node.js on a port of its own (`/node`)                   |
| `@leyyo/server-elysia`     | Bun, through an Elysia application; on Node.js on a port of its own (`/node`)                    |
| `@leyyo/server-cloudflare` | Cloudflare Workers: the peer from `CF-Connecting-IP`, `CF-Ray` as the invocation id, `waitUntil` |

They are tested on Node.js through their handler, on a local workerd (Miniflare: server-t478,
server-t612) and on Bun and Deno in Docker (`SERVER_FETCH_RUNTIMES=bun,deno npm test`); the
Elysia handler on Bun 1.4 was checked by hand (2026-12-16).

**What a runtime needs.** The core and the server keep the context of a call in
`AsyncLocalStorage` and use `node:` modules (busboy for multipart, zlib, `node:crypto`), so the
runtime has to offer them: Bun and Deno do, Workers with `nodejs_compat` (and
`nodejs_compat_populate_process_env` for config from the Worker's variables). A runtime without
them (Vercel's edge runtime) cannot run Leyyo, and Fastly and Akamai are not supported for this
reason. Static files and the packages' assets read the file system, which Workers lack: serve
static files from the platform. What is left for the edge (portable helpers in place of `node:`
modules, cron hosts) is leyyo/common-mono `docs/edge.md` and its todo common-217, common-218. The
details are in the READMEs of `@leyyo/server-fetch` and `@leyyo/server-cloudflare`.

**What it brings.**

- One set of controllers on a server, a function platform and the edge.
- The platform's own facts (peer, invocation id, background work) without code in the
  controllers.

**server-u69**

## CloudEvents from event triggers (planned, todo [36])

**Situation.** Function platforms deliver events (Eventarc, Azure Event Grid, Knative) as CNCF
CloudEvents: `ce-*` headers or a JSON envelope with `id`, `source`, `type` and `dataschema`.

**In NestJS.** Nothing built in; the handler reads the envelope by hand.

**What Leyyo would offer.** A binding between CloudEvents and Leyyo's messages: `id` and the
correlation id, `dataschema` and the data version, `source` and `type` and the topic, so an event
trigger runs through the same handler pipeline as a broker message.

**What it brings.**

- Event triggers of every cloud handled like the broker's messages.
- Correlation and data versions kept across a platform's own event system.

**server-u70**

## The peer of a call, apart from the address a framework reports (2026-11-27)

**Situation.** Express's `trust proxy` (which the GCP Functions Framework turns on) and Fastify's
`trustProxy` make `req.ip` the left-most `X-Forwarded-For` entry, which the client writes. A rate
limit, an address list or a trusted gateway keyed on it is passed with a new header per request.

**In NestJS.** `req.ip` of the adapter is all there is; whether it can be trusted depends on the
framework's setting, which a cloud runtime may turn on behind the application's back.

**What Leyyo offers.** Every request carries `peer` (`HttpRequest.peer`, `CallRequest.peer` of
`@leyyo/core`): the socket's `remoteAddress` on a server, whatever the framework's setting; on a
function platform what its own front end saw (API Gateway's `sourceIp`, the entry Azure's and
Google's front ends and an ALB append to `X-Forwarded-For`). `ip` stays what the framework
reports, for logs. `@leyyo/caller-ip` and the trusted gateways read only `peer`.

**What it brings.**

- A client's `X-Forwarded-For`, `Forwarded` or `X-Real-Ip` never moves the peer, on any provider
  (the shared suite checks it with `trust proxy` and `trustProxy` on).
- A function platform's peer is the platform's own entry, never one the client wrote further left.

**server-u396**

**server-e391** server-t388, server-t389, server-t390 — Turning on `trust proxy` (Express) or `trustProxy` (Fastify), or running on the GCP Functions Framework, which turns it on: `HttpRequest.ip` becomes the client's left-most `X-Forwarded-For` entry, but `peer`, which every trust decision reads, stays the socket's address (or the platform front end's entry).

## A download answered as a stream of bytes (2026-11-27)

**Situation.** A file kept in a bucket, a zip made on the fly or a CSV/XLSX export of a large table
does not fit in memory as one body, or should not: a few hundred calls of a few hundred megabytes
each take the pod down. The route must still answer its status (200, 206 for a range, 304 when the
client has it) and its headers (`Content-Length`, `Content-Range`, `ETag`, `Content-Disposition`).

**In NestJS.** A handler returns a `StreamableFile` around a Node.js `Readable`, or takes the
response object (`@Res()`) and pipes into it, which leaves the interceptors and the serializer out
of the call and ties the handler to Express or Fastify.

**What Leyyo offers.** A route with its own media type (`@Download`, `httpDownload.attach`,
`setContentType`) that returns an async iterable of `Uint8Array` or string chunks (an `async *`
method, a Node.js `Readable`, a web `ReadableStream`) answers them as the bytes of the body, with
the handler's status and headers, on every provider. The provider writes them with backpressure
(the next chunk is read when the socket has room), a client that leaves stops the handler's
iterator and aborts `ctx.signal`, and a HEAD request never reads them. The core passes the chunks of
such a route (`answers-result`) past the output pipeline. Server-sent events and NDJSON stay as they
were: only another media type answers bytes.

**What it brings.**

- A download of any size holds one chunk in memory at a time, never the whole file.
- Ranges and conditional requests are the handler's status and headers, as for any answer.
- Function platforms read the chunks to the end and send one body, within their answer limits.

**server-u405** server-t397, server-t398, server-t399, server-t400, server-t401, server-t402, server-t403, server-t404

## A 404 traced like any other answer (2026-11-27)

**Situation.** A client calls a path that has no route: a typo, an old link, a scanner trying
thousands of paths. The support desk gets the 404 with its correlation id and looks it up in the
logs, as for any other error; the dashboards count the 404s next to the other answers.

**In NestJS.** A path without a route is answered by the global exception filters
(`Cannot GET /x`). A correlation id is the application's own (a middleware, `nestjs-cls`), and
whether it runs for a path no route takes depends on how it is mounted.

**What Leyyo offers.** The answers without a route (404 `RouteNotFoundError`, 405 with `Allow`,
the 204 of `OPTIONS`) run in a call context of their own, on every provider through the same path
(`unmatchedReply`): the caller's correlation id when it is well-formed, else a new one (or the
platform's request id), in the header and in the error body; the application's error filters and
the log lines in that context; the metrics and the access log without a route.

**What it brings.**

- Every 404 has its own correlation id, never the one of the application's start.
- A malformed or too long incoming id is replaced, as on a route.
- The metrics count it with `route=""` and an unknown method as `_OTHER`, so a flood of made-up
  paths adds no series; the context costs about 3 µs per 404 (measured in memory and on
  `node:http`).

**server-u409** server-t406, server-t407, server-t408

## Controllers that load on their first call (2026-11-28)

**Situation.** An orders service has an admin API and a reports API next to its busy order
routes. The reports import a spreadsheet library and a chart renderer; they are called a few times
a day, yet every pod (and every cold start of a function) pays for their imports.

**In NestJS.** `LazyModuleLoader` loads a module on demand, but not its controllers: routes are
registered at bootstrap from loaded classes only, so a controller always loads with the
application. The workaround is a thin controller that imports a lazy module inside its handler,
the route declared in one place and the code in another.

**What Leyyo offers.** `@Lazy()` on the controller. `leyyo extract` writes its routes into
`src/leyyo/gen/lazy.ts` from the source (the controller and the contract it extends); the server
mounts them at start without importing the file, reports them on the hub and finds route
conflicts and reserved paths there. The first call of any route loads the class once (calls that
come meanwhile share the load), runs the checks that need the class (the input, security, signed
links, the upload storage) and answers. A load that fails answers that call with the hidden 500
and the next call tries again; a stale record is a developer warning, and a route the class no
longer serves answers 500 instead of something else. `LEYYO_LAZY=off` mounts every controller
eagerly for the tests, and `httpServer.loadLazy()` loads them all for what describes every route
(the served OpenAPI document).

**What it brings.**

- The cold start and the memory of a pod carry only the controllers that are called; the rest
  costs a record of plain JSON until its first call.
- The declaration stays on the class, as on any controller; no unit and no proxy controller.
- A route of a lazy controller is closed by the same checks as an eager one, at its first call;
  in production a route without security never runs its handler.

**Why it is shaped this way.** The record holds only what mounting needs (method, path, version,
event stream, upload storage), read as literals, so a route is never guessed; everything else is
read from the class when it loads, where the checks can see it. Until then the server cannot know
whether a `POST` takes files, so its first request is read within the upload limit, the larger of
the two.

**server-u416** server-t411, server-t412, server-t413, server-t414, server-t415

## A deprecated route that tells its clients (2026-11-28)

**Situation.** An orders service moves `GET /orders/:orderId` to `/v2/orders/:orderId` and will
remove the old route in 3.0, around June 2027. The mobile apps and two partner integrations still
call the old one. A changelog entry is read by few; the clients need to learn it from the answers
they already get, and their tools (API gateways, client SDKs, linters of traffic) know the
standard headers.

**In NestJS.** `@ApiOperation({ deprecated: true })` of `@nestjs/swagger` marks the document only.
The headers are written by hand, with `@Header()` on each handler or in an interceptor, the dates
and the successor kept apart from the document's mark; an interceptor's `map` does not run for an
error answer, and a guard that refuses the call answers before `@Header()` is applied.

**What Leyyo offers.** `@Deprecated` of `@leyyo/core` with days on the handler (or on the
controller for all its routes): every answer of the route, its errors and refused inputs included,
carries `Deprecation: @<epoch seconds>` (RFC 9745), `Sunset: <HTTP date>` (RFC 8594) and
`Link: </v2/orders>; rel="successor-version"` (RFC 5829) when `use` is a path. The handler's own
`Link` is kept and joined. The same decorator gives the `leyyo.core.deprecated.used` warning and
the `deprecated: true` of the OpenAPI document (leyyo/doc-mono).

```ts
@Get('/:orderId')
@Deprecated({
  since: '2.4',
  removeIn: '3.0',
  use: '/v2/orders',
  deprecatedAt: '2026-12-01',
  sunset: '2027-06-01',
})
one(input: OrderIdDto): Promise<OrderDto> { ... }
```

**What it brings.**

- One declaration for the code, the document and the wire; the dates cannot drift between them.
- A client sees the deprecation on an error too, where it is most likely to look.
- A lazy controller's routes carry the headers from their first call.
- A deprecation by versions only stays internal: no header until the days are known.

**Why it is shaped this way.** RFC 9745 and RFC 8594 take dates while `since` and `removeIn` are
versions, so the days are options of their own and nothing is sent without them (decided by the
user, 2026-11-28). The method's deprecation wins over the class's as a whole, so a route never
mixes the dates of two declarations.

**server-u419** server-t417, server-t418

**server-d420** server-t417 — A route deprecated by versions only: no `Deprecation`, `Sunset` or
`Link` header, while the warning and the OpenAPI mark still go.

**server-e421** server-t418 — A lazy controller deprecated as a whole with a method deprecated on
its own: the method's `Sunset` and `Link` go, not the class's `Deprecation`; the first call, which
loads the class, carries them.

## At parity with NestJS

Some features work about as well in Nest, natively or with a well-known package:

- CORS (`cors` of `.http(...)`, preflights answered before any route) and Nest's `enableCors`;
  security headers (`securityHeaders`, helmet's options) and helmet.
- Compression (Brotli, zstd, gzip on the thread pool), `ETag` with 304 and the compression
  middleware and Express's etag; Leyyo adds `Server-Timing`.
- Cookies (`@Cookie`, `setCookie`), `@Download` and `StreamableFile`, nested queries
  (`query: 'nested'` with `qs`) and Express's extended query parser.
- API versions: Leyyo picks them from the media type only (`@Version`), while Nest also offers URI,
  header and custom strategies.
- Express and Fastify themselves; in Nest, their plugins can be used directly.

**server-u71** server-t171, server-t192, server-t197, server-t198, server-t199, server-t208

**server-e311** server-t193, server-t201, server-t209

**server-d312** server-t170, server-t210

## Numeric ids beside slugs, and a path that goes on: patterns and wildcards (2026-12-23)

**Situation.** A catalog answers `/shelves/12` by id and `/shelves/top` by name, and serves the
files of a shelf below it at any depth (`/shelves/12/files/2026/photo.jpg`).

**In NestJS.** On Express 5 the path takes a named wildcard (`*path`, a list of parts) but no
pattern any more; on Fastify a pattern and an unnamed `*`. The same controller reads its parameters
differently by the platform, and which of two overlapping routes answers follows the order they
were written in.

**What Leyyo offers.** `:shelfId(\\d+)` and `*path` in the route path, the same on every provider:
the pattern picks its values and leaves the rest to the next route, the wildcard gives the rest of
the path as one decoded text, and the order is by specificity (fixed, pattern, parameter,
wildcard), never by the order of the code (server-41).

```ts
@Get('/:shelfId(\\d+)/files/*path')
file(input: ShelfFile): Promise<StreamableFile> { ... } // input.path: '2026/photo.jpg'
```

**What it does not bring.** Groups, alternatives across slashes and optional parts; a wildcard in
the middle of a path; a pattern in the `route` label of the metrics.

**server-u659** server-t654, server-t655, server-t656, server-t657

## A library's own HTTP protocol on the server's port: raw paths (2026-12-23)

**Situation.** A team's browsers sit behind proxies that cut WebSocket upgrades, so Socket.IO has
to fall back to long polling: plain GET and POST requests below `/socket.io/`, which the library
answers itself, on the same port as the API.

**In NestJS.** The Socket.IO adapter attaches Engine.IO to the `node:http` server behind Nest's
back: it takes the `'request'` listeners off the server and puts its own in front, on every
platform alike. Nothing of Nest knows the path is taken, a route below it is never reached without
a word, and a function platform fails only when a client connects.

**What Leyyo offers.** `addRawPath` of the HTTP server provider: a provider-level handler for the
requests of one path prefix, handed on as `node:http` made them, before any routing, on every
server on `node:http` (node, Express, Fastify, Koa, Hono and Elysia on Node.js).

```ts
const remove = provider.get(HttpServerProvider).addRawPath({
  path: '/orders-api/socket.io',
  handle: (request, response) => engine.handleRequest(request, response),
});
```

**What it brings.**

- One way in for every framework: the prefix is checked when it is added (a path below the server,
  not under `/leyyo/`, not taken twice), the longest prefix wins and the disposer gives it back.
- A function platform or a fetch runtime refuses it at start (`leyyo.http.raw-path-unsupported`),
  not at the first client.
- A handler that throws answers the standard 500 and is logged; the timeouts and the connection
  limits of the server hold, and a target the server refuses (`..`, `//`) never reaches the
  library.

**What it does not bring.** Anything the server does for a route: the body, CORS, the security
headers, the metrics and the access log are the handler's own business. It is a door for a
library, not a second way to write endpoints (`@leyyo/websocket-socketio` uses it for long
polling).

**server-u675** server-t663, server-t664, server-t665, server-t666, server-t667

## A function's correlation id is the trace id, with or without a tracer (2026-12-23)

**Situation.** A Cloud Run function is called without a correlation header; its logs should be
found by the id Cloud Trace already shows for the request.

**In NestJS.** Nothing joins the two: a correlation id is an interceptor the team writes, and the
trace id reaches the logs only through the OpenTelemetry log instrumentation.

**What Leyyo offers.** The GCP provider takes the trace id as the correlation id of such a call.
It asks the tracer of the application first (`tracing.idsOf` of `@leyyo/core`, which
`@leyyo/app-otel` answers with its propagators), so the id is the one the call's span gets,
whatever format the propagators read. Without a tracer, when it names none, or when it fails on
the headers, the provider reads `traceparent`, then `X-Cloud-Trace-Context`, then takes the
execution id: the correlation by trace id needs no `@leyyo/app-otel` (server-28, kept so
2026-12-23).

**Why it is shaped this way.** The two patterns stay in the provider as the fallback rather than
in the core: `X-Cloud-Trace-Context` is Google's own header, and a function without a tracer
answered with its trace id before; taking that away would change the logs of every such function.

**server-u676** server-t272, server-t653, server-t661, server-t662

## A server attached too late is refused where it is attached (2026-12-23)

**Situation.** A team attaches its HTTP server in a class of its own, and one day the line moves
into a ready hook, or into code that runs after the start. The application has no controllers of
its own (it serves the documents, a WebSocket endpoint or gRPC-Web), so nothing fails: the start
passes, and the port is never opened.

**In NestJS.** There is no late attach: the HTTP adapter is an argument of `NestFactory.create`,
so the application cannot exist without it. A second server started by hand is the team's own
code, and Nest's routes, pipes and filters are not on it.

**What Leyyo offers.** A provider is attached by a line of the application, at a moment the
application chooses, so the moment is checked: `HttpServerHost` mounts the routes when the
application gets ready, and from then until it stops an HTTP server attached to the area is
refused in its own `attach()` with `leyyo.http.late-server`, whose stack is the line to move and
whose fix names where it belongs (before the start or in a bootstrap hook).

**Why it is shaped this way.** A late data source is opened late, and a late WebSocket or gRPC
server joins; a late HTTP server is refused instead, because the other packages hand it their
routes once, at `ready`, and cannot do it again: a server mounted late would listen without the
documents, the upgrades and the infra endpoints. A clear failure at the start is better than a
server that answers half of the application (record-39, decided by proposal 2026-12-23).

**What it does not bring.** A way to attach a server while the application runs; a second
application of the process (after the shutdown of the first) attaches as before.

server-t677, server-t678, server-t679, server-t680, server-t681, server-t682

## A request pays only for what is read (2026-12-23)

**What it is.** The fixed cost of a request was measured and cut (server-532): a GET of one
record through the memory server went from 4.5 to 3.7 µs on the built package and from 6.8 to
5.0 µs in a bundle that keeps function names; `npm run bench` reproduces a later request (memory
and `node:http`), start to first answer by the number of routes, and the first calls of a process.

**Who needs it.** A service with many small calls (a gateway behind another, the bulk endpoint, a
function billed by the millisecond), and whoever changes the request path and wants to know what
the change cost before it ships.

**How it shows.** Nothing changes in what a route answers. Without a metrics package, the access
log and `serverTiming`, the server takes no time of a request and builds no labels; with
`SERVER_LOOP_HOLD_WARN_MS=0` or before it listens, the loop watch counts no route. The setters of
`HTTP_RESPONSE` work when they are taken off the object, as before.

**Why it is shaped this way.** Each cut removes work nobody read (prd.11) or work done twice, never
a feature behind a switch: the measures come back the moment something reads them. The benches run
the built packages in a fresh worker, because a number taken through the test runner's loader
measures the loader. They are not part of `npm run check`: a time depends on the machine.

**What it does not bring.** A lower cost in `@leyyo/core` (about 45 % of a memory request, 20 % of a
`node:http` one) or in Node.js's HTTP server; `docs/design.md` lists what is left there.

server-t694, server-t695, server-t696, server-t697, server-t698, server-t699, server-t700
