import { developerWarnings, testResets } from '@leyyo/core';

/** The lowest Node.js major version Leyyo runs on (`engines` of every package: `>=26`). */
const NODE_MAJOR = 26;

/**
 * What a function platform offers until its managed runtime runs Node.js 26 as generally
 * available, by the provider's `tech`; looked up on 2026-11-18 (see the READMEs of
 * `@leyyo/server-aws`, `-azure`, `-gcp`).
 */
const ADVICE: Readonly<Record<string, string>> = {
  'aws-lambda':
    'Use the nodejs26.x runtime (public preview, GA planned for November 2026), or a container image or provided.al2023 function that brings its own Node.js 26 with the Lambda runtime interface client.',
  'azure-functions':
    'Run the function app on Linux (Flex Consumption, Premium or Dedicated) with Node.js 26 (preview), or as a custom container with Node.js 26; Linux Consumption stops at Node.js 22 and Windows offers 22 and 24.',
  'google-functions':
    'Deploy with --runtime nodejs26 (preview), or run the application as a Cloud Run service from a node:26 container image with @leyyo/server-node, Express or Fastify.',
};

/** Checks the Node.js version a function platform runs the application on. */
export interface NodeRuntime {
  /**
   * Warns once per process (`leyyo.server.platform.node`) when `version` is below Node.js 26,
   * naming the platform and what it offers instead: managed runtimes of function platforms follow
   * new Node.js versions months late, and Leyyo's code needs 26. Nothing is stopped.
   * @param platform - The provider's `tech` (`aws-lambda`, `azure-functions`, `google-functions`).
   * @param version - The running version, `process.versions.node` by default.
   * @returns Whether the version is new enough.
   */
  check(platform: string, version?: string): boolean;
  /** Forgets that the warning was given. Only for tests. */
  $testReset(): void;
}

class NodeRuntimeImpl implements NodeRuntime {
  private _isChecked = false;

  check(platform: string, version: string = process.versions.node): boolean {
    const major = Number.parseInt(version.replace(/^v/, ''), 10);
    const isEnough = Number.isNaN(major) || major >= NODE_MAJOR;
    if (isEnough || this._isChecked) {
      return isEnough;
    }
    this._isChecked = true;
    const advice = ADVICE[platform] ?? 'Use its newest runtime, or a container image of node:26.';
    developerWarnings.warn(
      'leyyo.server.platform.node',
      `${platform} runs the application on Node.js ${version}; Leyyo needs ${String(NODE_MAJOR)} or later`,
      {
        platform,
        nodeVersion: version,
        required: `>=${String(NODE_MAJOR)}`,
        hint: 'Leyyo uses features of Node.js 26 (engines >=26); managed runtimes of function platforms add a new Node.js version months after its release, so an older one may fail in ways that are hard to trace.',
        fix: `Run the platform on Node.js 26 or later. ${advice}`,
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
