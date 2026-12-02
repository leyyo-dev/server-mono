/**
 * A dependency loaded with `import()` at its first use instead of at startup, so an application
 * that never needs it never pays for loading it (its cold start). The load runs once; calls that
 * come while it runs share it, and a failed load is tried again by the next call.
 */
export class LazyModule<T> {
  private _loaded: T | undefined;
  private _loading: Promise<T> | undefined;

  /** @param _import Loads the module: `() => import('qs')`. */
  constructor(private readonly _import: () => Promise<T>) {}

  /** The module once it has loaded; `undefined` before. */
  get loaded(): T | undefined {
    return this._loaded;
  }

  /** Loads the module, once; at once when it has loaded already. */
  load(): Promise<T> {
    if (this._loaded !== undefined) {
      return Promise.resolve(this._loaded);
    }
    this._loading ??= this._import().then(
      (m) => {
        this._loaded = m;
        return m;
      },
      (e: unknown) => {
        this._loading = undefined;
        throw e;
      },
    );
    return this._loading;
  }

  /**
   * Starts the load without waiting for it, when it is known at startup that the module will be
   * needed; a failure is left to the first real use, which loads again and throws it there.
   */
  preload(): void {
    this.load().catch(() => undefined);
  }
}
