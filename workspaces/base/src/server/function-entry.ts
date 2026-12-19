import { nodeAssetSource, packageAssets } from '@leyyo/core';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A frame of V8's structured stack, as far as it is read here. */
interface StackFrame {
  getFileName(): string | null | undefined;
}

/**
 * The entry module of a function: the module that asks a function provider for its handler
 * (`AwsLambdaProvider.handler()`). On a function platform the main script (`process.argv[1]`) is
 * the platform's own runtime, so the application's assets (`types.json`, texts, static files)
 * are not next to it; they are next to the entry module, as the build puts them there.
 */
export interface FunctionEntry {
  /**
   * Makes the `assets` folder next to the entry module the application's asset folder
   * (`packageAssets.useAppDir`), when that folder exists. The provider's `handler()` calls it, so
   * the entry module is the first module on the stack that is not the provider's own (the
   * provider's when everything is one bundle, which is the entry module then). Nothing changes
   * when the application set its folder itself, when the files come from a bundle (an edge
   * runtime), when the entry module cannot be told (a runtime without V8's stack API) or when it
   * has no `assets` folder next to it: the folder next to the main script stays then.
   */
  useAssets(): void;
}

class FunctionEntryImpl implements FunctionEntry {
  useAssets(): void {
    // A bundle has no folders, and a folder the application chose is never replaced.
    if (
      packageAssets.source !== nodeAssetSource ||
      packageAssets.appDir !== nodeAssetSource.appLocation()
    ) {
      return;
    }
    // This method and its caller (the provider's handler()) are the first two frames.
    const [, provider, ...callers] = this._files();
    const file = callers.find((f) => f !== undefined && f !== provider) ?? provider;
    if (file === undefined) {
      return;
    }
    const assets = join(dirname(file), 'assets');
    if (assets !== packageAssets.appDir && nodeAssetSource.list(assets) !== undefined) {
      packageAssets.useAppDir(assets);
    }
  }

  /**
   * The file of each frame of the stack, from the caller of this method on, read from V8's
   * structured stack, so source maps (`--enable-source-maps`) never turn one into the path of a
   * source file; `undefined` for a frame without a file (native code, `node:` modules). Empty
   * when the runtime cannot tell.
   */
  private _files(): readonly (string | undefined)[] {
    if (!('captureStackTrace' in Error)) {
      return [];
    }
    // The hook as a plain property: it is put back as it was, whatever it was.
    const host = Error as { prepareStackTrace?: unknown };
    const previous = host.prepareStackTrace;
    const holder: { stack?: unknown } = {};
    let frames: unknown;
    try {
      host.prepareStackTrace = (_error: Error, sites: unknown): unknown => sites;
      Error.captureStackTrace(holder);
      // The stack is prepared when it is read.
      frames = holder.stack;
    } finally {
      host.prepareStackTrace = previous;
    }
    if (!Array.isArray(frames)) {
      return [];
    }
    // The first frame is this method.
    return (frames as readonly Partial<StackFrame>[]).slice(1).map((frame) => {
      const name = typeof frame.getFileName === 'function' ? frame.getFileName() : undefined;
      if (typeof name !== 'string' || name === '' || name.startsWith('node:')) {
        return undefined;
      }
      // An ES module's frame names its URL, a CommonJS module's its path.
      return name.startsWith('file:') ? fileURLToPath(name) : name;
    });
  }
}

/** The entry module of a function, and the application's assets next to it. */
export const functionEntry: FunctionEntry = new FunctionEntryImpl();
