import type { SignedLinkStore } from '../server/signed-links.ts';

/** The marks of one process, in memory: for tests and examples, never for an application. */
class MemorySignedLinkStoreImpl implements SignedLinkStore {
  readonly name = 'memory';
  private readonly _marks = new Map<string, number>();

  open(): Promise<void> {
    return Promise.resolve();
  }

  use(id: string, expiresAt: Date): Promise<boolean> {
    if (this._marks.has(id)) {
      return Promise.resolve(false);
    }
    this._marks.set(id, expiresAt.getTime());
    return Promise.resolve(true);
  }

  prune(before: Date): Promise<number> {
    let count = 0;
    for (const [id, endsMs] of this._marks) {
      if (endsMs < before.getTime()) {
        this._marks.delete(id);
        count++;
      }
    }
    return Promise.resolve(count);
  }
}

/**
 * A new store of signed links in memory, for tests and examples: its marks live in the process,
 * so a restart or a second pod would take a used link again.
 */
export function memorySignedLinkStore(): SignedLinkStore {
  return new MemorySignedLinkStoreImpl();
}
