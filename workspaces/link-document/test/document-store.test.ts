import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { documents, type DocumentBase } from '@leyyo/document';
import { DocumentCouchbase } from '@leyyo/document-couchbase';
import { DocumentDynamodb } from '@leyyo/document-dynamodb';
import { dynamodb } from '@leyyo/document-dynamodb/sdk';
import { DocumentFirestore } from '@leyyo/document-firestore';
import { DocumentMongodb } from '@leyyo/document-mongodb';
import { DocumentMemory } from '@leyyo/document/testing';
import { signedLinkStoreSuite } from '@leyyo/server-testing';
import { signedLinks } from '@leyyo/server';
import { SignedLinkDocument } from '@leyyo/server-link-document';
import { documentSignedLinkStore } from '../src/document-signed-link-store.ts';
import { vitestKit } from '@leyyo/test/vitest';

let count = 0;
const memory = async (name?: string): Promise<DocumentMemory> => {
  count++;
  const store = DocumentMemory.create(name ?? `link-${String(count)}`)
    .configure({})
    .attach();
  await store.connect();
  return store;
};

/** Removes every mark of a collection, so a test starts empty. */
const empty = async (store: DocumentBase, collection: string): Promise<void> => {
  const marks = store.collection(collection);
  for (const found of await marks.find({ isConsistent: true })) {
    await marks.remove(found.key);
  }
};

describe('memory', () => {
  afterEach(async () => {
    for (const store of documents.list()) {
      await store.close();
    }
    documents.$testReset();
  });

  // The memory store of @leyyo/document answers every query, so the shared suite always runs.
  signedLinkStoreSuite('document memory', async () => {
    const store = documentSignedLinkStore(await memory(), { shouldCreateCollections: true });
    await store.open();
    return store;
  });

  test('[server-t363] finds the document store by its name and plans one collection', async () => {
    await memory('accounts');
    const store = documentSignedLinkStore('accounts', { collection: 'links' });
    await store.open();
    assert.equal(store.name, 'document:accounts');
    assert.deepEqual(await store.planSchema?.(), [
      'collection links, index ix_links_expires (expiresAt)',
    ]);
  });

  test('[server-t364] an unknown name or another kind of object is a developer error', async () => {
    const unknown = (await testTool.rejectionOf(
      documentSignedLinkStore('none').open(),
    )) as DeveloperError;
    assert.equal(unknown.code, 'leyyo.http.signed-link.document.not-found');
    const wrong = (await testTool.rejectionOf(
      documentSignedLinkStore({} as DocumentBase).open(),
    )) as DeveloperError;
    assert.equal(wrong.code, 'leyyo.http.signed-link.document.wrong-kind');
  });

  test('[server-t579] SignedLinkDocument attaches the store to signedLinks once, and only after configure', async () => {
    signedLinks.$testReset();
    // The setup reads the schema config at attach; outside a lifecycle the test loads it.
    if (!config.isLoaded) {
      config.load({ sources: [testTool.source({})] });
    }
    const codeOf = (run: () => unknown): string | undefined =>
      (testTool.errorOf(run) as DeveloperError | undefined)?.code;
    assert.equal(
      codeOf(() => SignedLinkDocument.create().attach()),
      'leyyo.http.signed-link.document.not-configured',
    );
    const setup = SignedLinkDocument.create().configure({ document: 'accounts' });
    assert.equal(
      codeOf(() => setup.configure({ document: 'accounts' })),
      'leyyo.http.signed-link.document.configured',
    );
    const store = setup.attach();
    assert.equal(signedLinks.get(), store);
    assert.equal(
      codeOf(() => SignedLinkDocument.create().configure({ document: 'accounts' }).attach()),
      'leyyo.http.signed-link.name-taken',
    );
    await memory('accounts');
    assert.equal(await signedLinks.consume('a', new Date(Date.now() + 60_000)), true);
    assert.equal(await signedLinks.consume('a', new Date(Date.now() + 60_000)), false);
    signedLinks.$testReset();
  });
});

// MongoDB runs when DOCUMENT_MONGODB_URL is set (ly-mongo); every test gets a collection of its own.
const mongo = testTool.envOf('DOCUMENT_MONGODB');
const mongoUrl = mongo['url'];
describe.skipIf(mongoUrl === undefined)('mongodb', () => {
  vitestKit.useRealRun({
    package: '@leyyo/server-link-document',
    target: 'MongoDB 8 (mongo:8)',
    kind: 'container',
  });
  let store: DocumentMongodb | undefined;
  const suffix = Date.now().toString(36);
  const made: string[] = [];

  beforeAll(async () => {
    store = DocumentMongodb.create('link-mongodb')
      .configure({ url: mongoUrl ?? '', database: mongo['database'] ?? 'leyyo_test' })
      .attach();
    await store.connect();
  });

  afterAll(async () => {
    for (const name of made) {
      await store?.native.db(mongo['database'] ?? 'leyyo_test').dropCollection(name);
    }
    await store?.close();
    documents.$testReset();
  });

  signedLinkStoreSuite('mongodb', async () => {
    assert.ok(store !== undefined, 'the MongoDB store did not open');
    count++;
    const collection = `links_${suffix}_${String(count)}`;
    made.push(collection);
    const links = documentSignedLinkStore(store, { collection, shouldCreateCollections: true });
    await links.open();
    return links;
  });
});

// Couchbase runs when DOCUMENT_COUCHBASE_URL is set (ly-couchbase); one collection for the file,
// emptied before each test.
const couchbase = testTool.envOf('DOCUMENT_COUCHBASE');
const couchbaseUrl = couchbase['url'];
describe.skipIf(couchbaseUrl === undefined)('couchbase', () => {
  vitestKit.useRealRun({
    package: '@leyyo/server-link-document',
    target: 'Couchbase Server 8.0.3 (couchbase/server:8.0.3)',
    kind: 'container',
  });
  let store: DocumentCouchbase | undefined;
  const collection = `links_${Date.now().toString(36)}`;

  beforeAll(async () => {
    store = DocumentCouchbase.create('link-couchbase')
      .configure({
        url: couchbaseUrl ?? '',
        bucket: couchbase['bucket'] ?? 'leyyo_test',
        scope: '_default',
        username: couchbase['username'] ?? '',
        password: couchbase['password'] ?? '',
      })
      // Generous: the tests share a busy machine.
      .native({
        timeouts: {
          connectTimeout: 120_000,
          bootstrapTimeout: 120_000,
          kvTimeout: 60_000,
          queryTimeout: 120_000,
          managementTimeout: 120_000,
        },
      })
      .attach();
    await store.connect();
    await documentSignedLinkStore(store, { collection, shouldCreateCollections: true }).open();
    // A new collection takes a moment before it takes writes and queries.
    const marks = store.collection(collection);
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        await marks.insert('probe', {});
        await marks.remove('probe');
        await marks.find({ limit: 1, isConsistent: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }, 600_000);

  afterAll(async () => {
    if (store?.isConnected === true) {
      await store.connected.bucket
        .collections()
        .dropCollection(collection, '_default')
        .catch(() => undefined);
      await store.close();
    }
    documents.$testReset();
  }, 300_000);

  signedLinkStoreSuite('couchbase', async () => {
    assert.ok(store !== undefined, 'the Couchbase store did not open');
    await empty(store, collection);
    const links = documentSignedLinkStore(store, { collection });
    await links.open();
    return links;
  });
});

// Firestore runs when FIRESTORE_EMULATOR_HOST is set (ly-firestore-emulator); every test gets a
// collection of its own, and the emulator keeps nothing on restart.
const firestoreHost = testTool.envOf('FIRESTORE')['emulatorHost'];
describe.skipIf(firestoreHost === undefined)('firestore', () => {
  vitestKit.useRealRun({
    package: '@leyyo/server-link-document',
    target: 'Firestore emulator (gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators)',
    kind: 'emulator',
  });
  let store: DocumentFirestore | undefined;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    store = DocumentFirestore.create('link-firestore')
      .configure({ projectId: 'leyyo-test', emulatorHost: firestoreHost ?? '' })
      .attach();
    await store.connect();
  }, 120_000);

  afterAll(async () => {
    await store?.close();
    documents.$testReset();
  });

  signedLinkStoreSuite('firestore', async () => {
    assert.ok(store !== undefined, 'the Firestore store did not open');
    count++;
    const links = documentSignedLinkStore(store, {
      collection: `links_${suffix}_${String(count)}`,
      shouldCreateCollections: true,
    });
    await links.open();
    return links;
  });
});

// DynamoDB runs when DOCUMENT_DYNAMODB_ENDPOINT is set (ly-dynamodb); one table for the file,
// emptied before each test and deleted at the end.
const dynamoEndpoint = testTool.envOf('DOCUMENT_DYNAMODB')['endpoint'];
describe.skipIf(dynamoEndpoint === undefined)('dynamodb', () => {
  vitestKit.useRealRun({
    package: '@leyyo/server-link-document',
    target: 'DynamoDB Local (amazon/dynamodb-local:latest)',
    kind: 'emulator',
  });
  let store: DocumentDynamodb | undefined;
  const collection = `links_${Date.now().toString(36)}`;

  beforeAll(async () => {
    store = DocumentDynamodb.create('link-dynamodb')
      .configure({ endpoint: dynamoEndpoint ?? '', region: 'local', tablePrefix: 'leyyo_test_' })
      .native({ credentials: { accessKeyId: 'local', secretAccessKey: 'local' } })
      .attach();
    await store.connect();
    await documentSignedLinkStore(store, { collection, shouldCreateCollections: true }).open();
  }, 120_000);

  afterAll(async () => {
    if (store?.isConnected === true) {
      await store.connected.raw.send(
        new dynamodb.DeleteTableCommand({ TableName: store.collection(collection).table }),
      );
      await store.close();
    }
    documents.$testReset();
  });

  signedLinkStoreSuite('dynamodb', async () => {
    assert.ok(store !== undefined, 'the DynamoDB store did not open');
    await empty(store, collection);
    const links = documentSignedLinkStore(store, { collection });
    await links.open();
    return links;
  });
});
