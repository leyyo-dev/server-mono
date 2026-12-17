<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██           ░██       ░████
          ░██           ░██      ░██
░████████ ░██ ░██████░████████░████████░███████ ░██░████░█████████████
░██    ░██░██      ░██  ░██      ░██  ░██    ░██░███    ░██   ░██   ░██
░██    ░██░██ ░███████  ░██      ░██  ░██    ░██░██     ░██   ░██   ░██
░███   ░██░██░██   ░██  ░██      ░██  ░██    ░██░██     ░██   ░██   ░██
░██░█████ ░██ ░█████░██  ░████   ░██   ░███████ ░██     ░██   ░██   ░██
░██
░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 platform
🟩 deployment
🟩 proxy
🟩 aws-lambda
🟩 azure-functions
🟩 google-functions
🟩 cloudflare-workers
🟩 bun
🟩 deno
🟩 node
🟩 fly
🟩 heroku
🟩 railway
🟩 render
🟩 akamai-cloud
🟩 fastly-compute
🟩 akamai-edgeworkers
🟩 akamai-functions
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/platform

The platforms Leyyo runs on, and those it cannot, as data; and a preset per container platform
that names the header its proxy writes the client's address into.

```bash
npm install @leyyo/platform @leyyo/core
```

`@leyyo/server-node` has it as a peer dependency, so an application on it has it already.

## The catalog

`platformCatalog` is one list of `PlatformEntry`: `id` (kebab case, also a keyword of this
package), `name`, `kind` (`PlatformKind`: `function`, `edge`, `runtime`, `container`), `support`
(`PlatformSupport`: `supported`, `unsupported`), `packageName` (the package an application runs
there with), `variable` (the environment variable that shows the platform), `preset`, `reason`
(why not, when unsupported), `note` and `docs` (the page the entry was checked against). The
READMEs, the site, the package catalog and the CLI read it instead of keeping lists of their own.

| Platform              | Kind      | Support     | Package                    | Variable                   | Preset                    |
| --------------------- | --------- | ----------- | -------------------------- | -------------------------- | ------------------------- |
| AWS Lambda            | function  | supported   | `@leyyo/server-aws`        | `AWS_LAMBDA_FUNCTION_NAME` |                           |
| Azure Functions       | function  | supported   | `@leyyo/server-azure`      | `FUNCTIONS_WORKER_RUNTIME` |                           |
| Cloud Run functions   | function  | supported   | `@leyyo/server-gcp`        |                            |                           |
| Cloudflare Workers    | edge      | supported   | `@leyyo/server-cloudflare` |                            |                           |
| Bun                   | runtime   | supported   | `@leyyo/server-fetch`      |                            |                           |
| Deno                  | runtime   | supported   | `@leyyo/server-fetch`      |                            |                           |
| Node.js               | runtime   | supported   | `@leyyo/server-node`       |                            |                           |
| Fly.io                | container | supported   | `@leyyo/server-node`       | `FLY_APP_NAME`             | `@leyyo/platform/fly`     |
| Heroku                | container | supported   | `@leyyo/server-node`       | `DYNO`                     | `@leyyo/platform/heroku`  |
| Railway               | container | supported   | `@leyyo/server-node`       | `RAILWAY_ENVIRONMENT_NAME` | `@leyyo/platform/railway` |
| Render                | container | supported   | `@leyyo/server-node`       | `RENDER`                   | `@leyyo/platform/render`  |
| Akamai Cloud (Linode) | container | supported   | `@leyyo/server-node`       |                            |                           |
| Fastly Compute        | edge      | unsupported |                            |                            |                           |
| Akamai EdgeWorkers    | edge      | unsupported |                            |                            |                           |
| Akamai Functions      | edge      | unsupported |                            |                            |                           |

Fastly Compute runs JavaScript inside WebAssembly without `node:` modules or a file system;
Akamai EdgeWorkers runs ES modules on its own engine without Node.js; Akamai Functions runs
WebAssembly through Spin. Neither `@leyyo/core` nor `@leyyo/server-fetch` runs on them.

## Presets

A container platform puts a proxy in front of the application. Its preset, imported once in the
entry module, gives `config.preset` of `@leyyo/core` the header that proxy writes the client's
address into, for `@leyyo/caller-ip`:

```ts
import '@leyyo/platform/fly';
```

| Module                    | Gives                                         | Source                                                                 |
| ------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| `@leyyo/platform/fly`     | `CALLER_IP_CLIENT_HEADER=Fly-Client-IP`       | https://docs.fly.io/networking/request-headers                         |
| `@leyyo/platform/heroku`  | `CALLER_IP_FORWARDED_HEADERS=X-Forwarded-For` | https://devcenter.heroku.com/articles/http-routing                     |
| `@leyyo/platform/railway` | `CALLER_IP_CLIENT_HEADER=X-Real-IP`           | https://docs.railway.com/networking/public-networking/specs-and-limits |
| `@leyyo/platform/render`  | `CALLER_IP_CLIENT_HEADER=CF-Connecting-IP`    | https://render.com/articles/host-pocketbase-on-render                  |

- **No preset trusts a proxy.** `@leyyo/caller-ip` believes these headers only from the addresses
  of `CALLER_IP_TRUSTED_PROXIES`, and none of these platforms publishes the addresses its proxy
  connects from (checked 2026-12-17). A guessed range would let any client that reaches the
  application choose its own address, so the deployment sets `CALLER_IP_TRUSTED_PROXIES` to the
  address the proxy connects from, as it sees it. Until then the caller of every call is the proxy.
- The values stand under every source, so the environment of a deployment still changes them.
- Calls over a platform's private network (Railway, Render, Fly) do not pass its proxy and may
  carry any of these headers; trust only the proxy's address, never the private range.

## The start-time warning

When `@leyyo/platform` is imported (`@leyyo/server-node` imports it), the start of the application
looks for the variable of every platform (`platformCheck.detect()`). A platform with a preset that
the application did not import is a developer warning, once (`leyyo.platform.preset.missing`):
its proxy's header would never be read. Nothing is stopped. `platformCheck.check(env)` runs the
same check on variables of its own; `platformCheck.isPresetApplied('fly')` tells whether a preset
was imported.
