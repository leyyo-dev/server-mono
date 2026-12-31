import { container, DeveloperError, Token } from '@leyyo/core';
import type * as LeyyoDocument from '@leyyo/document';
import type { SignedLinkStore } from '@leyyo/server';

/** `@leyyo/document`, loaded when the store first runs; importing the setup never loads it. */
type DocumentModule = typeof LeyyoDocument;
type DocumentBase = LeyyoDocument.DocumentBase;
type DocumentCollection = LeyyoDocument.DocumentCollection;

/** Options of the document store of signed links (`SignedLinkDocument.configure`). */
export interface DocumentSignedLinkStoreOptions {
  /** The collection of the marks; `leyyo_signed_link_uses` by default. */
  readonly collection?: string;
  /**
   * Creates the collection and its index whenever the store opens. Without it the schema step
   * `signed-link` of `@leyyo/core` makes them (`leyyo run core.schema`, or at the start where
   * `schemaSteps.isOnStart` says so).
   */
  readonly shouldCreateCollections?: boolean;
}

/** A document store, given by its name in `documents`, a DI token or the object (`prv.6.3`). */
export type DocumentRef = string | Token<DocumentBase> | DocumentBase;

/**
 * The marks of the links made for one use on a store of `@leyyo/document` (MongoDB, Couchbase,
 * DynamoDB, Firestore, Cosmos DB): a document per used link, keyed by its id, with `expiresAt` in
 * epoch milliseconds. A mark is an insert on the key, so of two calls at once one marks the link.
 */
class DocumentSignedLinkStore implements SignedLinkStore {
  private readonly _ref: DocumentRef;
  private readonly _collectionName: string;
  private readonly _shouldCreate: boolean;
  private _store: DocumentBase | undefined;
  private _collection: DocumentCollection | undefined;
  private _module: Promise<DocumentModule> | undefined;

  constructor(ref: DocumentRef, options: DocumentSignedLinkStoreOptions) {
    this._ref = ref;
    this._collectionName = options.collection ?? 'leyyo_signed_link_uses';
    this._shouldCreate = options.shouldCreateCollections ?? false;
  }

  get name(): string {
    return `document:${this._store?.name ?? (typeof this._ref === 'string' ? this._ref : '?')}`;
  }

  /**
   * Resolves the store and, with `shouldCreateCollections`, creates the collection and its index.
   * @throws {DeveloperError} `leyyo.http.signed-link.document.not-found`, `.wrong-kind`.
   */
  async open(): Promise<void> {
    await this._connect();
    if (this._shouldCreate) {
      await this.applySchema();
    }
  }

  async use(id: string, expiresAt: Date): Promise<boolean> {
    const collection = await this._connect();
    const m = await this._load();
    try {
      await collection.insert(id, { expiresAt: expiresAt.getTime() });
      return true;
    } catch (e) {
      if (e instanceof m.DocumentExistsError) {
        return false;
      }
      throw e;
    }
  }

  async prune(before: Date): Promise<number> {
    const collection = await this._connect();
    const m = await this._load();
    const ended = await collection.find({
      where: [{ path: 'expiresAt', op: 'lt', values: [before.getTime()] }],
      select: ['expiresAt'],
      isConsistent: true,
    });
    let removed = 0;
    for (const found of ended) {
      try {
        await collection.remove(found.key);
        removed++;
      } catch (e) {
        if (!(e instanceof m.DocumentMissingError)) {
          throw e;
        }
      }
    }
    return removed;
  }

  planSchema(): Promise<readonly string[]> {
    const c = this._collectionName;
    return Promise.resolve([`collection ${c}, index ix_${c}_expires (expiresAt)`]);
  }

  async applySchema(): Promise<void> {
    const collection = await this._connect();
    await collection.ensureCollection();
    await collection.ensureIndex({
      name: `ix_${this._collectionName}_expires`,
      fields: ['expiresAt'],
    });
  }

  /** The module of `@leyyo/document`, loaded once. */
  private _load(): Promise<DocumentModule> {
    this._module ??= import('@leyyo/document');
    return this._module;
  }

  /** The collection of the marks, resolved once. */
  private async _connect(): Promise<DocumentCollection> {
    if (this._collection === undefined) {
      this._store = this._resolve(await this._load());
      this._collection = this._store.collection(this._collectionName);
    }
    return this._collection;
  }

  /** The store of the reference (`prv.6.3`). */
  private _resolve(m: DocumentModule): DocumentBase {
    const ref = this._ref;
    if (typeof ref === 'string') {
      const found = m.documents.find(ref);
      if (found === undefined) {
        throw new DeveloperError(
          'leyyo.http.signed-link.document.not-found',
          `No document store is named "${ref}"; attach it before the application starts`,
          {
            name: ref,
            hint: 'A name is looked up in the pool of document stores (documents) when the store opens.',
            fix: `Create the store with the name "${ref}" (e.g. DocumentMongodb.create('${ref}').configure(...).attach()), or pass the store itself.`,
          },
        );
      }
      return found;
    }
    const value: unknown = ref instanceof Token ? container.get(ref) : ref;
    if (!(value instanceof m.DocumentBase)) {
      throw new DeveloperError(
        'leyyo.http.signed-link.document.wrong-kind',
        'The store takes a document store',
        {
          given: typeof value,
          hint: 'SignedLinkDocument takes a store of @leyyo/document: its name in documents, its token or the object.',
          fix: "SignedLinkDocument.create().configure({ document: 'main' }).attach(), or the store .attach() returned as document.",
        },
      );
    }
    // `instanceof` on the module's class reads its type arguments as `any`.
    return value as DocumentBase;
  }
}

/**
 * The store of signed links on a document store, given by name, token or object (`prv.6.3`);
 * `SignedLinkDocument.attach()` makes it, tests call it directly.
 */
export function documentSignedLinkStore(
  ref: DocumentRef,
  options: DocumentSignedLinkStoreOptions = {},
): SignedLinkStore {
  return new DocumentSignedLinkStore(ref, options);
}
