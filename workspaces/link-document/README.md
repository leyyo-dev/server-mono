<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████  ░███████ ░██░████░██    ░██ ░███████ ░██░████
░██       ░██    ░██░███    ░██    ░██░██    ░██░███
 ░███████ ░█████████░██      ░██  ░██ ░█████████░██
       ░██░██       ░██       ░██░██  ░██       ░██
 ░███████  ░███████ ░██        ░███    ░███████ ░██

░██░██          ░██
░██             ░██
░██░██░████████ ░██    ░██
░██░██░██    ░██░██   ░██
░██░██░██    ░██░███████
░██░██░██    ░██░██   ░██
░██░██░██    ░██░██    ░██

       ░██                                                                   ░██
       ░██                                                                   ░██
 ░████████ ░███████  ░███████ ░██    ░██░█████████████  ░███████ ░████████░████████
░██    ░██░██    ░██░██    ░██░██    ░██░██   ░██   ░██░██    ░██░██    ░██  ░██
░██    ░██░██    ░██░██       ░██    ░██░██   ░██   ░██░█████████░██    ░██  ░██
░██   ░███░██    ░██░██    ░██░██   ░███░██   ░██   ░██░██       ░██    ░██  ░██
 ░█████░██ ░███████  ░███████  ░█████░██░██   ░██   ░██ ░███████ ░██    ░██   ░████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 http
🟩 signed-links
🟩 document
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/server-link-document

The marks of signed links made for one use (`signedRoutes.url(..., { once: true })` and
`@Signed({ once: true })` of `@leyyo/server`) on a store of `@leyyo/document`: MongoDB, Couchbase,
DynamoDB, Firestore and Cosmos DB.

```bash
npm install @leyyo/server-link-document @leyyo/server @leyyo/document @leyyo/core
```

```ts
import { SignedLinkDocument } from '@leyyo/server-link-document';

SignedLinkDocument.create().configure({ document: 'main' }).attach(); // by name, token or object
```

- `SignedLinkDocument.create(name = 'main')` starts the setup,
  `configure({ document, collection, shouldCreateCollections })` names the document store (once: a
  second call is `leyyo.http.signed-link.document.configured`), and `attach()` builds the store and
  hands it to `signedLinks.attach(name, store)` of `@leyyo/server` (without `configure` it is
  `leyyo.http.signed-link.document.not-configured`); links run on `main` (server-t579).
  `@leyyo/document` is loaded when the store first runs, not when the setup is imported.

- The collection `leyyo_signed_link_uses` (`collection` to name another) holds a document per used link,
  keyed by its id, with `expiresAt` (the end of the link, epoch milliseconds) and the index
  `ix_leyyo_signed_link_uses_expires`. A mark is an insert on the key, so of two calls at once one marks
  the link; the other is refused.
- The schema step `signed-link` makes it (`leyyo run core.schema`, or at the start where
  `schemaSteps.isOnStart` says so); `shouldCreateCollections: true` makes it whenever the store
  opens.
- The marks of ended links are removed at most once an hour, on a use (server-t469).
- Developer errors: `leyyo.http.signed-link.document.not-found` (no store of the name),
  `.wrong-kind`.
- Tested with `signedLinkStoreSuite` of `@leyyo/server-testing`: the memory store always,
  MongoDB, Couchbase, Firestore and DynamoDB when their variables are set.
