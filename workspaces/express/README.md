<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

 ░███████░██    ░██░████████ ░██░████░███████  ░███████░███████
░██    ░██░██  ░██ ░██    ░██░███   ░██    ░██░██     ░██
░█████████ ░█████  ░██    ░██░██    ░█████████ ░███████░███████
░██       ░██  ░██ ░███   ░██░██    ░██              ░██     ░██
 ░███████░██    ░██░██░█████ ░██     ░███████  ░███████░███████
                   ░██
                   ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 express
🟩 provider

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/server-express

The Express HTTP server of the Leyyo platform: Express serves the routes of `@leyyo/server`. The routes, the input pipeline, the errors and the answers are Leyyo's; Express only takes the requests and writes the answers.

```bash
npm install @leyyo/server-express @leyyo/server @leyyo/core
```

```ts
import { ExpressProvider } from '@leyyo/server-express';

ExpressProvider.create()
  .express({ settings: { 'trust proxy': true } })
  .http({ port: 8040, contextPath: 'orders-api' })
  .attach();
```

Bodies are read by Leyyo (`readBody` of `@leyyo/server`): JSON up to `bodyLimitBytes`, multipart forms up to `uploadLimitBytes`; no Express body parser is needed. The query parser is Leyyo's (`simple`).

Express is installed by this package only; import it from here when the application needs it: `import { express } from '@leyyo/server-express'`. `native` is the Express application.
