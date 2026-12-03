import { developerWarnings, testResets } from '@leyyo/core';

/** The lowest Node.js major version Leyyo runs on (`engines` of every package: `>=24`). */
const NODE_MAJOR = 24;

/**
 * Where a function platform runs Node.js 24, by the provider's `tech`; looked up on 2026-11-25
 * (see the READMEs of `@leyyo/server-aws`, `-azure`, `-gcp`).
 */
const ADVICE: Readonly<Record<string, string>> = {
  'aws-lambda': 'Use the nodejs24.x runtime or a newer one.',
  'azure-functions':
    'Run the function app with Node.js 24 on Linux (Flex Consumption, Premium or Dedicated) or on Windows as a 64-bit process; the Linux Consumption plan stops at Node.js 22.',
  'google-functions': 'Deploy with --runtime nodejs24 or a newer one.',
};

/** Checks the Node.js version a function platform runs the application on. */
export interface NodeRuntime {
  /**
   * Warns once per process (`leyyo.server.platform.node`) when `version` is below Node.js 24,
   * naming the platform and what it offers instead: an older runtime may fail in ways that are
   * hard to trace, and Leyyo's code needs 24. Nothing is stopped.
   * @param platform - The provider's `tech` (`aws-lambda`, `azure-functions`, `google-functions`).
   * Another runtime (Bun, Deno, Cloudflare Workers) is not checked: it gives a Node.js version
   * of its compatibility layer, not of the engine that runs the code.
   * @param version - The running version, `process.versions.node` by default.
   * @param userAgent - The runtime's `navigator.userAgent` (`Node.js/24`, `Bun/1.3.0`,
   * `Deno/2.5.0`, `Cloudflare-Workers`) by default; only one starting with `Node.js/`, or none,
   * is checked.
   * @returns Whether the version is new enough; `true` for another runtime.
   */
  check(platform: string, version?: string, userAgent?: string): boolean;
  /** Forgets that the warning was given. Only for tests. */
  $testReset(): void;
}

class NodeRuntimeImpl implements NodeRuntime {
  private _isChecked = false;

  check(
    platform: string,
    version: string = process.versions.node,
    userAgent: string | undefined = (
      globalThis as { readonly navigator?: { readonly userAgent?: string } }
    ).navigator?.userAgent,
  ): boolean {
    if (userAgent !== undefined && !userAgent.startsWith('Node.js/')) {
      return true;
    }
    const major = Number.parseInt(version.replace(/^v/, ''), 10);
    const isEnough = Number.isNaN(major) || major >= NODE_MAJOR;
    if (isEnough || this._isChecked) {
      return isEnough;
    }
    this._isChecked = true;
    const advice = ADVICE[platform] ?? 'Use its newest runtime, or a container image of node:24.';
    developerWarnings.warn(
      'leyyo.server.platform.node',
      `${platform} runs the application on Node.js ${version}; Leyyo needs ${String(NODE_MAJOR)} or later`,
      {
        platform,
        nodeVersion: version,
        required: `>=${String(NODE_MAJOR)}`,
        hint: 'Leyyo uses features of Node.js 24 (engines >=24: Promise.try, the ES2025 target); an older runtime may fail in ways that are hard to trace.',
        fix: `Run the platform on Node.js 24 or later. ${advice}`,
      },
    );
    return isEnough;
  }

  $testReset(): void {
    this._isChecked = false;
  }
}

/** Checks the Node.js version of a function platform: `nodeRuntime.check('aws-lambda')`. */
export const nodeRuntime: NodeRuntime = new NodeRuntimeImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.node-runtime', () => {
  nodeRuntime.$testReset();
});
