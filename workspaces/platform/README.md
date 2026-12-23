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

`@leyyo/server` has it as a peer dependency and imports it, so an application on any server package
(`@leyyo/server-node`, Express, Fastify, Koa, Hono, Elysia, fetch, the clouds) has it already.

## The catalog

`platformCatalog` is one list of `PlatformEntry`: `id` (kebab case, also a keyword of this
package), `name`, `kind` (`PlatformKind`: `function`, `edge`, `runtime`, `container`), `support`
(`PlatformSupport`: `supported`, `unsupported`), `packageName` (the package an application runs
there with), `variable` (the environment variable that shows the platform), `deployFiles` (the
platform's own files in a project folder: `fly.toml`; `Procfile`, `heroku.yml`; `railway.json`,
`railway.toml`; `render.yaml`), `preset`, `reason` (why not, when unsupported), `note` and `docs`
(the page the entry was checked against). The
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

- **No preset trusts a proxy, and none will** (decided by the user, 2026-12-23). A preset names
  only the header. `@leyyo/caller-ip` believes that header only from the addresses of
  `CALLER_IP_TRUSTED_PROXIES`, and Fly.io, Heroku, Railway and Render publish no address range of
  their proxies (checked 2026-12-17). An invented range would be worse than none: it would let any
  client that reaches the application choose its own address.
- **Until the deployment sets `CALLER_IP_TRUSTED_PROXIES`, the address of every caller is the
  proxy's**: the header is ignored and the caller has the address of the connection, which is the
  platform's proxy. Set the key to the address or range the proxy connects from, as the
  application sees it (the peer of a request that came through the proxy), e.g.
  `CALLER_IP_TRUSTED_PROXIES=10.0.12.0/24`. The start says so until it is set
  (`leyyo.platform.proxy.untrusted`, below).
- **The header is read only by `@leyyo/caller-ip`.** A preset without that package changes
  nothing: install it and import it in the entry module (`leyyo.platform.preset.unread`, below).
- The values stand under every source, so the environment of a deployment still changes them.
- Calls over a platform's private network (Railway, Render, Fly) do not pass its proxy and may
  carry any of these headers; trust only the proxy's address, never the private range.

## The start-time warnings

`@leyyo/server` imports `@leyyo/platform`, so every server package runs the check and none imports
it: `@leyyo/server-node`, `-express`, `-fastify`, `-koa`, `-hono`, `-elysia`, `-fetch` and the
clouds. The start of the application looks once for the variable of every platform
(`platformCheck.detect()`), whatever the number of its servers; each finding is a developer
warning, logged once, and nothing is stopped:

| Warning                          | When, on a platform seen by its variable                                | What to do                                                   |
| -------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------ |
| `leyyo.platform.preset.missing`  | the platform has a preset the application did not import                | import it once in the entry module                           |
| `leyyo.platform.proxy.untrusted` | the preset is imported, `CALLER_IP_TRUSTED_PROXIES` is not set          | set it in the deployment; until then the caller is the proxy |
| `leyyo.platform.preset.unread`   | the preset is imported, `@leyyo/caller-ip` is not loaded in the process | install and import `@leyyo/caller-ip`, or remove the preset  |

- `CALLER_IP_TRUSTED_PROXIES` counts as set when the environment has it or the loaded config has a
  value for it from any source (a config file, a `config.preset` of the application).
- Off the platform (a developer machine, where its variable is not set) nothing is warned, also
  with the preset imported.
- `platformCheck.check(env)` runs the same check on variables of its own and answers the platforms
  warned of; `platformCheck.isPresetApplied('fly')` tells whether a preset was imported.
