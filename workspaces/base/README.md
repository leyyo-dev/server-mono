<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 http
🟩 rest
🟩 controller

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/server

The Leyyo server for Node.js: it serves the HTTP contract of `@leyyo/common-http` (leyyo/common-mono:
`@HttpApi`, `@Get` / `@Post` / `@Put` / `@Patch` / `@Delete`, the field sources `@Path`, `@Query`,
`@Header`, `@Cookie`, `@Body`, `@Upload`, `@Status`, `@Throws`, `HttpList` and `PageQuery`), the same contract
the remote client of leyyo/http-mono calls. This package holds `@Controller`, the http-server
provider area and the server itself, the router and the function platforms. The framework is a provider of its own package: `@leyyo/server-node` here, Express,
Fastify and the cloud platforms in leyyo/server-mono (`@leyyo/server-express`, ...). Providers
run the shared tests of `@leyyo/server/testing` (`serverSuite`); a platform that refuses
malformed JSON itself says so with `{ isJsonRefusedByPlatform: true }`.

Front ends never use this package; they share only types with the backend (the leyyo `web`
rule).

```bash
npm install @leyyo/server @leyyo/common-http @leyyo/core
```

```ts
import { contract, Get, HttpApi, Path, Post } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';

class OrderIdDto {
  @Path() @Field('integer') orderId!: number;
}

@HttpApi('/orders')
class OrderApi {
  @Get('/:orderId') @Input(OrderIdDto) @Output(OrderDto)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }
}

@Controller()
class OrderController extends OrderApi {
  override async one(input: OrderIdDto): Promise<OrderDto> { ... }
}
```

A field without a source decorator comes from the query (`GET`, `DELETE`) or the body (`POST`,
`PUT`, `PATCH`), or from the path when the route has a parameter of its name. A list route
declares `@Output(HttpList.type(OrderDto))` and returns `HttpList.of(items, { limit, offset, total })`:
the answer is `{ items, pagination }`, with `pagination` always there (`{}` for a list that is not
paged, `HttpList.of(items)`; `more` for a list that doesn't count its records). Paging is never sent
in headers.

A handler answers text instead of JSON (e.g. Prometheus metrics) by setting its media type and
returning a string: `ctx.find(HTTP_RESPONSE)?.setContentType('text/plain; version=0.0.4; charset=utf-8')`.
Errors are still JSON. Providers write every reply through `replyPayload(reply)`.

Bodies are read within `bodyLimitBytes`: JSON, and url-encoded forms like a query (a repeated
field is a list); multipart forms within `uploadLimitBytes`. `@Cookie('SessionId')` reads a field
from the `Cookie` header; a handler sets cookies with
`ctx.find(HTTP_RESPONSE)?.setCookie('session', id, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 3600 })`,
each sent as a `Set-Cookie` header of its own.

Two options of `.http(...)`, both off by default, as an API gateway in front usually does the
same:

```ts
FastifyProvider.create()
  .http({
    contextPath: 'orders-api',
    // Preflights are answered before any route; refused origins get no CORS headers.
    cors: { origins: ['https://app.example.com'], credentials: true, maxAgeSeconds: 600 },
    // helmet's headers (HSTS, nosniff, frame options, referrer policy, CSP...): true or helmet's options.
    securityHeaders: { frameguard: { action: 'deny' } },
  })
  .attach();
```

`cors` takes `origins` (a list, `'*'` or a check; not `'*'` with `credentials`), `methods`,
`headers` (the ones the browser asks for by default), `exposeHeaders` (the correlation header by
default) and `maxAgeSeconds`. Both go on every answer, errors and unknown routes included; the
handler's own headers win.

Error answers carry their message in the language of the call (`callLanguage` of `@leyyo/core`,
set by `@leyyo/caller-language`; the server never reads `Accept-Language` itself) when the
application set its error texts once at startup, `errorTexts.use(new MapErrorTextSource({ tr: { OrderLockedError: 'Sipariş {{orderId}} kilitli' } }))`.
The items of a `MultipleError` are localized one by one, and such answers carry `Content-Language`.
Without error texts the message is the error's own; 5xx messages stay hidden either way. Errors
before a route runs (no route, an unreadable body) use the default language
(`callLanguage.setDefault`).

Every call writes a few small values into the context when it starts, named after the
OpenTelemetry conventions: `httpCall.method`, `httpCall.route` (the template,
`/orders-api/orders/:orderId`) and `httpCall.path` (the raw path); on a function platform also
`faasCall.invocationId` and `faasCall.isColdStart`. The request and the answer stay out of the
context: middleware and handlers read them through the handler context,
`ctx.get(HTTP_REQUEST)` and `ctx.find(HTTP_RESPONSE)`, never through `asl`.

`httpServer.dispatch(request)` answers a request through the mounted routes without a network
(the full path, context path included), e.g. the entries of a bulk request.

In tests, `MemoryHttpProvider` answers requests without a network:
`MemoryHttpProvider.create().attach()`, `httpServer.mount()`, then `inject({ method, path })`.

Writing a provider: extend `HttpServerProvider` and `HttpServerSetup` for a framework that listens, or `HttpFunctionProvider` for a function platform (no port; `dispatch` answers one request, with `faas: { invocationId }` for the context, `startFunction()` starts the application on the first call). Every answer goes through `this.finish(reply, origin)` and every request first asks `this.preflight(method, headers)`, so CORS and the security headers work the same everywhere; `replyHeaders(reply)` gives the headers with lists (`Set-Cookie`) as arrays. `readBody` reads JSON, url-encoded and multipart bodies within the limits (`parseForm` for a framework that parses url-encoded bodies itself), `HttpRouter` finds routes for providers without a router, and `errorReply` gives the public error body of errors that happen before a handler runs (`localizeErrorReply` localizes an error reply built another way).
