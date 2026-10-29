<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/server-mono

The HTTP server of the Leyyo platform for Node.js: the contract and the server (`@leyyo/server`)
and its providers, the frameworks and the clouds that serve its routes. The core (`@leyyo/core`)
lives in leyyo/common-mono and is installed from the registry. All workspaces share one version.

| Workspace | Folder               | Package                 | What it is                                                                  |
| --------- | -------------------- | ----------------------- | --------------------------------------------------------------------------- |
| base      | `workspaces/base`    | `@leyyo/server`         | the HTTP contract, the server and the `http-server` area (`x-be-component`) |
| node      | `workspaces/node`    | `@leyyo/server-node`    | the `node:http` server (`x-be-component`)                                   |
| express   | `workspaces/express` | `@leyyo/server-express` | the Express server (`x-be-component`)                                       |
| fastify   | `workspaces/fastify` | `@leyyo/server-fastify` | the Fastify server (`x-be-component`)                                       |
| aws       | `workspaces/aws`     | `@leyyo/server-aws`     | the AWS servers: Lambda (`x-be-component`)                                  |

## Commands

| Command                     | What it does                                              |
| --------------------------- | --------------------------------------------------------- |
| `npm run check`             | typecheck, lint, format check, knip and the tests         |
| `npm run build`             | builds every workspace into its `dist/`                   |
| `npm test`                  | runs the tests of every workspace                         |
| `npm run test:dist`         | runs the tests against the built `dist/` output           |
| `npm run fix`               | formats and fixes lint problems                           |
| `npm run version:bump`      | raises the version of every workspace (the last number)   |
| `npm run publish:verdaccio` | publishes every workspace that is not in the registry yet |
