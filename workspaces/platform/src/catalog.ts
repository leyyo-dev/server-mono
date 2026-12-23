import type { PlatformEntry } from './types.ts';

/**
 * What every container preset leaves to the deployment: the addresses the platform's proxy
 * connects from. The header the preset names is believed only from them (`CALLER_IP_TRUSTED_PROXIES`
 * of `@leyyo/caller-ip`), and no platform below publishes them.
 */
const TRUST_NOTE =
  'The platform publishes no address range for its proxy, so the preset trusts none: set CALLER_IP_TRUSTED_PROXIES to the address the proxy connects from (the peer of a request, as the deployment sees it), or the header is never believed and the caller is the proxy.';

/**
 * The platforms Leyyo runs on and those it cannot, as data: read by the READMEs, the site, the
 * package catalog of the portal and the CLI (`leyyo doctor`, `leyyo new --platform`). Checked
 * against each platform's documentation on 2026-12-17 (`docs`, `preset.source`).
 *
 * The presets of the container platforms only name the header their proxy writes the client
 * address into. Which header is believed is a security decision (a wrong trusted range lets any
 * client choose its address), so every value comes from the platform's own page and none of them
 * names a trusted range: no platform here publishes one.
 */
export const platformCatalog: readonly PlatformEntry[] = [
  {
    id: 'aws-lambda',
    name: 'AWS Lambda',
    kind: 'function',
    support: 'supported',
    packageName: '@leyyo/server-aws',
    variable: 'AWS_LAMBDA_FUNCTION_NAME',
    docs: 'https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars-runtime.html',
  },
  {
    id: 'azure-functions',
    name: 'Azure Functions',
    kind: 'function',
    support: 'supported',
    packageName: '@leyyo/server-azure',
    variable: 'FUNCTIONS_WORKER_RUNTIME',
    docs: 'https://learn.microsoft.com/en-us/azure/azure-functions/functions-app-settings',
  },
  {
    id: 'google-functions',
    name: 'Cloud Run functions',
    kind: 'function',
    support: 'supported',
    packageName: '@leyyo/server-gcp',
    note: 'No variable: K_SERVICE is set in every Cloud Run container, functions and services alike, so it does not tell a function from a container that runs @leyyo/server-node.',
    docs: 'https://docs.cloud.google.com/run/docs/container-contract',
  },
  {
    id: 'cloudflare-workers',
    name: 'Cloudflare Workers',
    kind: 'edge',
    support: 'supported',
    packageName: '@leyyo/server-cloudflare',
    note: 'Needs the nodejs_compat flag; a Worker has no process environment to show it.',
    docs: 'https://developers.cloudflare.com/workers/runtime-apis/nodejs/',
  },
  {
    id: 'bun',
    name: 'Bun',
    kind: 'runtime',
    support: 'supported',
    packageName: '@leyyo/server-fetch',
    note: 'Also @leyyo/server-hono and @leyyo/server-elysia; the runtime shows itself by its Bun global, not by a variable.',
    docs: 'https://bun.com/docs/api/http',
  },
  {
    id: 'deno',
    name: 'Deno',
    kind: 'runtime',
    support: 'supported',
    packageName: '@leyyo/server-fetch',
    note: 'Also @leyyo/server-hono; the runtime shows itself by its Deno global, not by a variable.',
    docs: 'https://docs.deno.com/runtime/fundamentals/http_server/',
  },
  {
    id: 'node',
    name: 'Node.js',
    kind: 'runtime',
    support: 'supported',
    packageName: '@leyyo/server-node',
    note: 'Also @leyyo/server-express, -fastify, -koa, -hono and -elysia; Node.js 24 or later.',
    docs: 'https://nodejs.org/api/http.html',
  },
  {
    id: 'fly',
    name: 'Fly.io',
    kind: 'container',
    support: 'supported',
    packageName: '@leyyo/server-node',
    variable: 'FLY_APP_NAME',
    deployFiles: ['fly.toml'],
    preset: {
      module: '@leyyo/platform/fly',
      // "Fly-Client-IP: The IP address of the client from the perspective of Fly Proxy." The
      // right-most X-Forwarded-For entry is an address of the app, not the client's.
      values: { CALLER_IP_CLIENT_HEADER: 'Fly-Client-IP' },
      source: 'https://docs.fly.io/networking/request-headers',
    },
    note: `Machines listen on internal_port and may stop when idle. Behind another proxy (a CDN) Fly-Client-IP is that proxy's address. ${TRUST_NOTE}`,
    docs: 'https://docs.fly.io/machines/runtime-environment',
  },
  {
    id: 'heroku',
    name: 'Heroku',
    kind: 'container',
    support: 'supported',
    packageName: '@leyyo/server-node',
    variable: 'DYNO',
    deployFiles: ['Procfile', 'heroku.yml'],
    preset: {
      module: '@leyyo/platform/heroku',
      // "If the Heroku router receives a request with the X-Forwarded-For header already present,
      // the originating IP detected by the router is appended to the right-side of the list."
      values: { CALLER_IP_FORWARDED_HEADERS: 'X-Forwarded-For' },
      source: 'https://devcenter.heroku.com/articles/http-routing',
    },
    note: `No functions (Heroku Functions was retired); a web dyno listens on PORT; only Eco dynos sleep. DYNO: https://devcenter.heroku.com/articles/dyno-startup-behavior. ${TRUST_NOTE}`,
    docs: 'https://devcenter.heroku.com/articles/http-routing',
  },
  {
    id: 'railway',
    name: 'Railway',
    kind: 'container',
    support: 'supported',
    packageName: '@leyyo/server-node',
    variable: 'RAILWAY_ENVIRONMENT_NAME',
    deployFiles: ['railway.json', 'railway.toml'],
    preset: {
      module: '@leyyo/platform/railway',
      // "X-Real-IP for identifying client's remote IP." X-Forwarded-For is not documented.
      values: { CALLER_IP_CLIENT_HEADER: 'X-Real-IP' },
      source: 'https://docs.railway.com/networking/public-networking/specs-and-limits',
    },
    note: `A container on PORT that may sleep when idle. Calls over the private network (*.railway.internal) do not pass the edge and may carry any X-Real-IP. ${TRUST_NOTE}`,
    docs: 'https://docs.railway.com/reference/variables',
  },
  {
    id: 'render',
    name: 'Render',
    kind: 'container',
    support: 'supported',
    packageName: '@leyyo/server-node',
    variable: 'RENDER',
    deployFiles: ['render.yaml'],
    preset: {
      module: '@leyyo/platform/render',
      // Cloudflare adds CF-Connecting-IP to every public request and refuses one a client sent
      // (403); X-Forwarded-For is appended to, so its left part is the client's own.
      values: { CALLER_IP_CLIENT_HEADER: 'CF-Connecting-IP' },
      source: 'https://render.com/articles/host-pocketbase-on-render',
    },
    note: `A web service on PORT; the free plan spins down when idle. Calls over the private network do not pass Cloudflare and may carry any CF-Connecting-IP. ${TRUST_NOTE}`,
    docs: 'https://render.com/docs/environment-variables',
  },
  {
    id: 'akamai-cloud',
    name: 'Akamai Cloud (Linode)',
    kind: 'container',
    support: 'supported',
    packageName: '@leyyo/server-node',
    note: 'Plain servers and Linode Kubernetes Engine, like DigitalOcean: no proxy of the platform, so no preset; whatever stands in front (a NodeBalancer, an Ingress) is the deployment’s to trust.',
    docs: 'https://techdocs.akamai.com/cloud-computing/docs/linode-kubernetes-engine',
  },
  {
    id: 'fastly-compute',
    name: 'Fastly Compute',
    kind: 'edge',
    support: 'unsupported',
    reason:
      'JavaScript runs inside WebAssembly (StarlingMonkey), not Node.js: only WASI modules, no node: modules and no file system, so neither @leyyo/core nor @leyyo/server-fetch runs there. Look again if the core loses its node: imports (server-479).',
    docs: 'https://www.fastly.com/documentation/guides/compute/developer-guides/javascript/',
  },
  {
    id: 'akamai-edgeworkers',
    name: 'Akamai EdgeWorkers',
    kind: 'edge',
    support: 'unsupported',
    reason:
      'ES modules on Akamai’s own engine without Node.js: no node: modules, a dependency tree of height 5 at most, only Akamaized hosts and EdgeKV to call.',
    docs: 'https://techdocs.akamai.com/edgeworkers/docs/limitations',
  },
  {
    id: 'akamai-functions',
    name: 'Akamai Functions',
    kind: 'edge',
    support: 'unsupported',
    reason: 'WebAssembly through Spin, without Node.js: no node: modules.',
    docs: 'https://techdocs.akamai.com/akamai-functions/docs',
  },
];
