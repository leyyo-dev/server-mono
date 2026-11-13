# @leyyo/server-render

@Render: the answer of a route as a page of a template (the template area of @leyyo/template), and its error page

```ts
import { Render, httpRender } from '@leyyo/server-render';
import { TemplateMustache } from '@leyyo/template-mustache';

TemplateMustache.create().attach();
httpRender.configure({ error: 'error' }); // the error page of every @Render route

@Controller({ path: '/orders' })
class OrderPages {
  @Get('/:orderId')
  @Output(OrderDto)
  @Render('order-detail', { error: 'order-error' })
  detail(input: OrderIdDto): Promise<OrderDto> { ... }
}
```

- The template (`src/assets/templates/order-detail.mustache`) gets `{ data }`: the answer the API
  would send as JSON, after `@Output` (required on the route). It answers `text/html`.
- Texts, dates, numbers, amounts, the call's context fields marked `render` and the application
  come through the helpers of `@leyyo/template` (`{{#t}}`, `{{#date}}`, `{{#money}}`,
  `{{#context}}`, `{{#app}}`).
- The engine is the only template engine attached, or the one named by `engine` of `@Render` or
  `httpRender.configure`: its name in the `template` area, a DI token, or the engine itself
  (`prv.6.3`). It is resolved when the server mounts the route, so a missing or ambiguous engine
  stops the start (`leyyo.http.render.no-engine`).
- An error of the route is answered with the error page (`error` of `@Render`, else the one of
  `httpRender.configure`; `false` for none) with the status of the error; the page gets `{ error }`,
  the `ErrorResponse` of the call in its language. Without one, or when it fails, the plain page
  of Leyyo answers: the status, the message (and those of the items), the name, the correlation id
  and the time, every value escaped, no style, no script and no text of its own. `error: false`
  answers the standard JSON error body.
- While the route is off for maintenance (503): the page the maintenance command brings, else the
  maintenance template (`maintenance` of `@Render` or `httpRender.configure`; it gets `{ error }`,
  whose params hold `reason` and `until`), else the error page.
- A handler answers a DTO, a list or nothing; bytes, a text, a stream, `@Download` or
  `setContentType` are developer errors.
- `@leyyo/server` knows only JSON; this package adds its writer to `httpBodyWriters` when it is
  imported.
