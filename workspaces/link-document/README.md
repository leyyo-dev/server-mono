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
import { signedLinks } from '@leyyo/server';
import { documentSignedLinkStore } from '@leyyo/server-link-document';

signedLinks.use(documentSignedLinkStore('main')); // the store by its name, token or object
```

- The collection `signed_link_uses` (`collection` to name another) holds a document per used link,
  keyed by its id, with `expiresAt` (the end of the link, epoch milliseconds) and the index
  `ix_signed_link_uses_expires`. A mark is an insert on the key, so of two calls at once one marks
  the link; the other is refused.
- The schema step `signed-link` makes it (`leyyo run core.schema`, or at the start where
  `schemaSteps.isOnStart` says so); `shouldCreateCollections: true` makes it whenever the store
  opens.
- The marks of ended links are removed at most once an hour, on a use (server-t469).
- Developer errors: `leyyo.http.signed-link.document.not-found` (no store of the name),
  `.wrong-kind`.
- Tested with `signedLinkStoreSuite` of `@leyyo/server-testing`: the memory store always,
  MongoDB, Couchbase, Firestore and DynamoDB when their variables are set.
