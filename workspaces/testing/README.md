<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

   ░██                        ░██   ░██
   ░██                        ░██
░████████░███████  ░███████░████████░██░████████  ░████████
   ░██  ░██    ░██░██         ░██   ░██░██    ░██░██    ░██
   ░██  ░█████████ ░███████   ░██   ░██░██    ░██░██    ░██
   ░██  ░██              ░██  ░██   ░██░██    ░██░██   ░███
    ░████░███████  ░███████    ░████░██░██    ░██ ░█████░██
                                                        ░██
                                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 server
🟩 testing
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (test tooling).

# @leyyo/server-testing

The shared tests of the server packages, on Vitest: every server provider runs them from its own
test file, over the network with `fetch` or through its sender, every store of signed links runs
`signedLinkStoreSuite`, and every package runs `guardSuite` on its package guard.

```bash
npm install --save-dev vitest @leyyo/server-testing
```

```ts
import { serverSuite, inputSuite, signedLinkStoreSuite, guardSuite } from '@leyyo/server-testing';

serverSuite(1, (http) => NodeHttpProvider.create().http(http).attach());
guardSuite(3, '@leyyo/server-aws', () => import('@leyyo/server-aws'), [
  '@leyyo/core',
  '@leyyo/server',
]);
```

It is a test package: a dev dependency of tests only, never a dependency of production code, so
an application installed with `npm ci --omit=dev` carries neither it nor Vitest. The fakes that
need no Vitest (memory drivers and helpers) stay in `@leyyo/server/testing`.

## Exports

- `serverSuite`: the shared tests of a server provider, over the network or through a `SuiteSender` for providers without a port.
- `inputSuite`: the input fuzz tests of a provider, the same two ways.
- `signedLinkStoreSuite`: the shared tests of a store of signed links, on an open store the test gives.
- `guardSuite`: the guard tests of a package: it is registered under its shared symbol, and loading a second copy fails with `leyyo.core.package.duplicate`.

Types:

- `SuiteOptions`: what a platform does on its own, before Leyyo sees the request; `isStreamed` for a provider that runs through `send` but sends streamed answers as they come (a fetch platform), so the stream tests (a broken NDJSON answer, a client that cancels the body) run as on a server.
- `SuiteSender`: sends a request to a provider without a network: builds the platform's event from the web `Request` and turns its result into a `Response`.
