import { DeveloperError, logger, schemaSteps, testResets } from '@leyyo/core';

const log = logger.named('leyyo.http.SignedLinks');

/** How often the marks of ended links are pruned, at most: once an hour, on a use. */
const PRUNE_EVERY_MS = 3_600_000;

/**
 * Where the links made for one use (`signedRoutes.url(..., { once: true })`) are marked used: a
 * table or a collection of the application's database (`@leyyo/server-link-sql`,
 * `@leyyo/server-link-document`), never a cache, since a lost mark would open a used link again.
 */
export interface SignedLinkStore {
  /** For logs: `sql:main`, `memory`. */
  readonly name: string;
  /** Checks or connects what it needs; called once, before the first use. */
  open(): Promise<void>;
  /**
   * Marks a link used, atomically: `true` when this call marked it, `false` when it was marked
   * before (of two calls at once, one gets `true`). `expiresAt` is the end of the link, after
   * which its mark may go.
   */
  use(id: string, expiresAt: Date): Promise<boolean>;
  /** Removes the marks of links that ended before `before`; gives how many. */
  prune(before: Date): Promise<number>;
  /** What the schema step `signed-link` would make; a store without a schema has none. */
  planSchema?(): Promise<readonly string[]>;
  /** Makes the tables or collections (the schema step `signed-link`). */
  applySchema?(): Promise<void>;
}

/** The store of the links made for one use, and their marks. */
export interface SignedLinks {
  /** Whether a store is attached. */
  readonly isConfigured: boolean;
  /**
   * Attaches the store; the application does it once, before the start.
   * @throws {DeveloperError} `leyyo.http.signed-link.store-set` for a second one.
   */
  use(store: SignedLinkStore): void;
  /**
   * Marks a link used: `true` the first time. Opens the store on the first call (making its
   * schema where `schemaSteps.isOnStart` says so) and prunes ended marks at most once an hour.
   * @throws {DeveloperError} `leyyo.http.signed-link.no-store` without a store.
   */
  consume(id: string, expiresAt: Date): Promise<boolean>;
  /** What the schema step `signed-link` would make: the plan of the store, `[]` without one. */
  planSchema(): Promise<readonly string[]>;
  /** Makes the schema of the store (the step `signed-link` of `leyyo run core.schema`). */
  applySchema(): Promise<void>;
  /** Forgets the store. Only for tests. */
  $testReset(): void;
}

class SignedLinksImpl implements SignedLinks {
  private _store: SignedLinkStore | undefined;
  private _opened: Promise<void> | undefined;
  private _prunedAt = 0;

  get isConfigured(): boolean {
    return this._store !== undefined;
  }

  use(store: SignedLinkStore): void {
    if (this._store !== undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.store-set',
        'The store of signed links is attached twice',
        {
          store: store.name,
          current: this._store.name,
          hint: 'The marks of used links live in one store; a second one would let a link used in the first work again.',
          fix: 'Call signedLinks.use(store) once, where the application is set up.',
        },
      );
    }
    this._store = store;
  }

  async consume(id: string, expiresAt: Date): Promise<boolean> {
    const store = this._get();
    this._opened ??= this._open(store);
    try {
      await this._opened;
    } catch (e) {
      // A failed open is tried again by the next call.
      this._opened = undefined;
      throw e;
    }
    const isFirst = await store.use(id, expiresAt);
    this._pruneSometimes(store);
    return isFirst;
  }

  async planSchema(): Promise<readonly string[]> {
    return (await this._store?.planSchema?.()) ?? [];
  }

  async applySchema(): Promise<void> {
    await this._store?.applySchema?.();
  }

  $testReset(): void {
    this._store = undefined;
    this._opened = undefined;
    this._prunedAt = 0;
  }

  /** Makes the schema when the start does it, then opens the store. */
  private async _open(store: SignedLinkStore): Promise<void> {
    if (store.applySchema !== undefined && schemaSteps.isOnStart()) {
      await store.applySchema();
    }
    await store.open();
  }

  /** Prunes the ended marks without waiting, at most once an hour; a failure is logged. */
  private _pruneSometimes(store: SignedLinkStore): void {
    const now = Date.now();
    if (now - this._prunedAt < PRUNE_EVERY_MS) {
      return;
    }
    this._prunedAt = now;
    store.prune(new Date(now)).then(
      (count) => {
        if (count > 0) {
          log.debug('pruned the marks of ended links', { store: store.name, count });
        }
      },
      (e: unknown) => {
        log.warn('the marks of ended links could not be pruned', e, { store: store.name });
      },
    );
  }

  /** The store; a developer error without one. */
  private _get(): SignedLinkStore {
    if (this._store === undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.no-store',
        'A link made for one use needs a store of signed links',
        {
          hint: 'A link made for one use is marked used in a store, so it never works twice; without a store it could not be checked.',
          fix: "signedLinks.use(sqlSignedLinkStore('main')) of @leyyo/server-link-sql, or documentSignedLinkStore('main') of @leyyo/server-link-document, where the application is set up.",
        },
      );
    }
    return this._store;
  }
}

/** The store of the links made for one use: `signedLinks.use(sqlSignedLinkStore('main'))`. */
export const signedLinks: SignedLinks = new SignedLinksImpl();

// The step `signed-link` of `leyyo run core.schema`.
schemaSteps.add({
  name: 'signed-link',
  plan: () => signedLinks.planSchema(),
  apply: () => signedLinks.applySchema(),
});

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http.signed-links', () => {
  signedLinks.$testReset();
});
