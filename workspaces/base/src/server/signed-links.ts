import {
  config,
  deployment,
  DeveloperError,
  developerWarnings,
  logger,
  schemaSteps,
  testResets,
} from '@leyyo/core';
import { SignedLinkMemoryConfig } from '../config/signed-link-memory.config.ts';
import { memorySignedLinkStore } from '../testing/memory-signed-link-store.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('SignedLinks'));

/** How often the marks of ended links are pruned, at most: once an hour, on a use. */
const PRUNE_EVERY_MS = 3_600_000;

/**
 * Where the links made for one use (`signedRoutes.url(..., { once: true })`) are marked used: a
 * table or a collection of the application's database (`SignedLinkSql` of
 * `@leyyo/server-link-sql`, `SignedLinkDocument` of `@leyyo/server-link-document`), never a cache,
 * since a lost mark would open a used link again.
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

/** The name of the store links run on, and the one `signedLinks.get()` answers without a name. */
export const SIGNED_LINK_DEFAULT_NAME = 'main';

/** How a store of signed links is attached: the exception of a memory store. */
export interface SignedLinkAttachOptions {
  /**
   * Lets a memory store run outside `development` and `test`, with the reason: its marks live in
   * the process, so a restart or a second pod would take a used link again.
   * `SERVER_SIGNED_LINK_MEMORY_REASON` does the same for every memory store.
   */
  readonly memory?: { readonly reason: string };
}

/** The stores of the links made for one use, by name, and their marks. */
export interface SignedLinks {
  /** Whether the store `main` is attached. */
  readonly isConfigured: boolean;
  /** The names of the attached stores. */
  readonly names: readonly string[];
  /**
   * Adds a store by name; the setups of the store packages call it
   * (`SignedLinkSql.create().configure({ sql: 'main' }).attach()` of `@leyyo/server-link-sql`,
   * `SignedLinkDocument` of `@leyyo/server-link-document`). Links run on `main`. Only the
   * application attaches, before the start.
   * @throws {DeveloperError} `leyyo.http.signed-link.name-taken` for a name attached before;
   * `leyyo.http.signed-link.invalid-name` for a name that is not kebab-case.
   */
  attach(name: string, store: SignedLinkStore, options?: SignedLinkAttachOptions): SignedLinkStore;
  /**
   * Adds a memory store (one process): a developer warning in `development` and `test`; elsewhere
   * the routes of links made for one use are closed at the start unless a reason is given
   * (`memory: { reason }`, `SERVER_SIGNED_LINK_MEMORY_REASON`).
   * @throws {DeveloperError} The errors of `attach`.
   */
  attachMemory(name?: string, options?: SignedLinkAttachOptions): SignedLinkStore;
  /**
   * The store of a name (`main` by default). Without an attached `main`, a memory one is made for
   * it. A memory store is checked against the environment here, by its first use, once per store:
   * a process that never starts a server has no start to fail at. Before the config stage the
   * check waits (the variable cannot be read yet) for the start or for the next use.
   * @throws {DeveloperError} `leyyo.http.signed-link.unknown` for another name never attached;
   * `leyyo.http.signed-link.memory-refused` for a memory store outside `development` and `test`
   * without a reason.
   */
  get(name?: string): SignedLinkStore;
  /** The store of a name, or `undefined`; makes none and checks none. */
  find(name?: string): SignedLinkStore | undefined;
  /**
   * What a route of links made for one use needs at the start: the store `main`, a memory one
   * made when none is attached (a developer warning in `development` and `test`). Answers the
   * refusal of a memory store outside them without a reason, so the server closes the route;
   * `undefined` when the route may run.
   */
  refusalOfMain(): DeveloperError | undefined;
  /**
   * Marks a link used in the store `main`: `true` the first time. Opens the store on the first
   * call (making its schema where `schemaSteps.isOnStart` says so) and prunes ended marks at most
   * once an hour.
   * @throws {DeveloperError} The errors of `get`.
   */
  consume(id: string, expiresAt: Date): Promise<boolean>;
  /** What the schema step `signed-link` would make: the plans of the stores, `[]` without one. */
  planSchema(): Promise<readonly string[]>;
  /** Makes the schema of the stores (the step `signed-link` of `leyyo run core.schema`). */
  applySchema(): Promise<void>;
  /** Forgets the stores. Only for tests. */
  $testReset(): void;
}

/** An attached store and how it came. */
interface Attached {
  readonly store: SignedLinkStore;
  readonly options: SignedLinkAttachOptions;
  readonly isMemory: boolean;
  opened?: Promise<void> | undefined;
}

const NAME = /^[a-z][a-z0-9-]{0,62}$/;

class SignedLinksImpl implements SignedLinks {
  private readonly _stores = new Map<string, Attached>();
  private _prunedAt = 0;
  /** The memory stores that passed the check: each is checked, and logged, once. */
  private readonly _memoryChecked = new WeakSet<Attached>();

  get isConfigured(): boolean {
    return this._stores.has(SIGNED_LINK_DEFAULT_NAME);
  }

  get names(): readonly string[] {
    return [...this._stores.keys()];
  }

  attach(
    name: string,
    store: SignedLinkStore,
    options: SignedLinkAttachOptions = {},
  ): SignedLinkStore {
    return this._add(name, { store, options, isMemory: false });
  }

  attachMemory(
    name = SIGNED_LINK_DEFAULT_NAME,
    options: SignedLinkAttachOptions = {},
  ): SignedLinkStore {
    return this._add(name, { store: memorySignedLinkStore(), options, isMemory: true });
  }

  get(name = SIGNED_LINK_DEFAULT_NAME): SignedLinkStore {
    const found = this._stores.get(name);
    if (found !== undefined) {
      if (found.isMemory && !this._memoryChecked.has(found)) {
        // A process that never starts a server has no start to fail at: the first use checks.
        const refusal = this._refusalOf(name, found);
        if (refusal !== undefined) {
          throw refusal;
        }
      }
      return found.store;
    }
    if (name !== SIGNED_LINK_DEFAULT_NAME) {
      throw new DeveloperError(
        'leyyo.http.signed-link.unknown',
        `No store ${name} of signed links`,
        {
          name,
          known: this.names,
          fix: `Attach it at setup, e.g. SignedLinkSql.create('${name}').configure({ sql: 'main' }).attach() of @leyyo/server-link-sql.`,
        },
      );
    }
    const attached: Attached = { store: memorySignedLinkStore(), options: {}, isMemory: true };
    // Made by a use: checked now, so a refused one fails that use and is never kept.
    const refusal = this._refusalOf(name, attached);
    if (refusal !== undefined) {
      throw refusal;
    }
    return this._add(name, attached);
  }

  find(name = SIGNED_LINK_DEFAULT_NAME): SignedLinkStore | undefined {
    return this._stores.get(name)?.store;
  }

  refusalOfMain(): DeveloperError | undefined {
    const found = this._stores.get(SIGNED_LINK_DEFAULT_NAME);
    if (found !== undefined) {
      return found.isMemory ? this._refusalOf(SIGNED_LINK_DEFAULT_NAME, found) : undefined;
    }
    try {
      this.get();
      return undefined;
    } catch (e) {
      if (e instanceof DeveloperError) {
        return e;
      }
      throw e;
    }
  }

  async consume(id: string, expiresAt: Date): Promise<boolean> {
    const store = this.get();
    const attached = this._stores.get(SIGNED_LINK_DEFAULT_NAME);
    if (attached !== undefined) {
      attached.opened ??= this._open(store);
      try {
        await attached.opened;
      } catch (e) {
        // A failed open is tried again by the next call.
        attached.opened = undefined;
        throw e;
      }
    }
    const isFirst = await store.use(id, expiresAt);
    this._pruneSometimes(store);
    return isFirst;
  }

  async planSchema(): Promise<readonly string[]> {
    const lines: string[] = [];
    for (const store of this._durable()) {
      lines.push(...((await store.planSchema?.()) ?? []));
    }
    return lines;
  }

  async applySchema(): Promise<void> {
    for (const store of this._durable()) {
      await store.applySchema?.();
    }
  }

  $testReset(): void {
    this._stores.clear();
    this._prunedAt = 0;
  }

  /** Adds a store by name. */
  private _add(name: string, attached: Attached): SignedLinkStore {
    if (!NAME.test(name)) {
      throw new DeveloperError(
        'leyyo.http.signed-link.invalid-name',
        `The store name ${name} of signed links is not kebab-case`,
        { name, fix: "Name it in lowercase kebab-case; links run on 'main'." },
      );
    }
    const current = this._stores.get(name);
    if (current !== undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.name-taken',
        `The store ${name} of signed links is attached already`,
        {
          name,
          store: attached.store.name,
          current: current.store.name,
          hint: 'The marks of used links live in one store; a second one would let a link used in the first work again.',
          fix: 'Attach each store once, with a name of its own, where the application is set up.',
        },
      );
    }
    this._stores.set(name, attached);
    return attached.store;
  }

  /**
   * `docs/stores.md` of leyyo/common-mono: a memory store is a warning in `development` and
   * `test`; elsewhere it needs a reason, else its refusal is answered. A store that passed is
   * marked, so it is checked and logged once; a refused one is asked again by the next use.
   */
  private _refusalOf(name: string, attached: Attached): DeveloperError | undefined {
    if (this._memoryChecked.has(attached)) {
      return undefined;
    }
    const environment = deployment.environment;
    if (environment === 'development' || environment === 'test') {
      developerWarnings.warn(
        'leyyo.http.signed.link.memory',
        `The store ${name} of signed links keeps its marks in memory`,
        {
          name,
          hint: 'A memory store keeps the marks in the process: a restart or a second pod would take a used link again; outside development and test it needs a reason.',
          fix: `Attach a store: SignedLinkSql.create('${name}').configure({ sql: 'main' }).attach() of @leyyo/server-link-sql, or SignedLinkDocument of @leyyo/server-link-document.`,
        },
      );
      this._memoryChecked.add(attached);
      return undefined;
    }
    if (!config.isLoaded) {
      // A use before the config stage: the variable cannot be read yet, so the check waits for
      // the start or for the first use after it.
      return undefined;
    }
    // The option first, the variable second; an empty text of one never hides the other.
    const reason = [
      attached.options.memory?.reason,
      config.get(SignedLinkMemoryConfig).reason,
    ].find((i) => typeof i === 'string' && i.trim() !== '');
    if (reason === undefined) {
      return new DeveloperError(
        'leyyo.http.signed-link.memory-refused',
        `The store ${name} of signed links would keep its marks in memory in ${environment}`,
        {
          name,
          environment,
          hint: 'A link made for one use is marked used in a store before the handler runs; a memory store forgets the marks on a restart and keeps them for one pod, so it runs outside development and test only with a stated reason.',
          fix: `For an application that runs one pod, state why memory is fine; one line is enough:\nSERVER_SIGNED_LINK_MEMORY_REASON='one pod'\n(or signedLinks.attachMemory('${name}', { memory: { reason: 'one pod' } })). With several pods, attach a shared store: SignedLinkSql.create('${name}').configure({ sql: 'main' }).attach().`,
        },
      );
    }
    developerWarnings.warn(
      'leyyo.http.signed.link.memory.exception',
      `The store ${name} of signed links keeps its marks in memory in ${environment}`,
      {
        name,
        environment,
        reason,
        hint: 'The reason is taken as given and cannot be checked. A memory store keeps the marks in the process: a restart or a second pod would take a used link again.',
      },
    );
    this._memoryChecked.add(attached);
    return undefined;
  }

  /** The stores that are not kept in memory. */
  private _durable(): SignedLinkStore[] {
    return [...this._stores.values()].filter((a) => !a.isMemory).map((a) => a.store);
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
}

/**
 * The stores of the links made for one use:
 * `SignedLinkSql.create().configure({ sql: 'main' }).attach()` of `@leyyo/server-link-sql`.
 */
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
