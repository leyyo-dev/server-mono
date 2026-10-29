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

HTTP server providers of the Leyyo platform for Node.js: the frameworks and the clouds that serve
the routes of `@leyyo/server`. The base package (`@leyyo/server`), the `node:http` provider
(`@leyyo/server-node`) and the core live in leyyo/common-mono; this repository installs them from
the registry. All workspaces share one version.

| Workspace | Folder               | Package                 | What it is                                 |
| --------- | -------------------- | ----------------------- | ------------------------------------------ |
| express   | `workspaces/express` | `@leyyo/server-express` | the Express server (`x-be-component`)      |
| fastify   | `workspaces/fastify` | `@leyyo/server-fastify` | the Fastify server (`x-be-component`)      |
| aws       | `workspaces/aws`     | `@leyyo/server-aws`     | the AWS servers: Lambda (`x-be-component`) |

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
