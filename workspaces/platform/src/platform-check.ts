import { developerWarnings } from '@leyyo/core';
import { platformCatalog } from './catalog.ts';
import { presetMarks } from './preset-marks.ts';
import type { PlatformEntry } from './types.ts';

/** The environment variables a check reads, by name. */
type PlatformEnv = Readonly<Record<string, string | undefined>>;

/** Finds the platform the application runs on and checks that its preset was applied. */
export interface PlatformCheck {
  /** The entry of a platform of `platformCatalog` by its id (`fly`); `undefined` for another. */
  find(id: string): PlatformEntry | undefined;
  /**
   * The platforms whose variable (`variable` of the entry) is set and not empty: the ones the
   * application runs on. A platform without a variable is never found.
   * @param env - The variables, `process.env` by default.
   */
  detect(env?: PlatformEnv): readonly PlatformEntry[];
  /** Whether the preset of a platform (`@leyyo/platform/fly`) was imported in this process. */
  isPresetApplied(id: string): boolean;
  /**
   * Warns (`leyyo.platform.preset.missing`, once per platform) of every platform found by
   * `detect` that has a preset the application did not import: its proxy's header is then never
   * read, and the caller of every call is the proxy. Nothing is stopped. Runs at the start of the
   * application (a lifecycle extension added when this package is imported; `@leyyo/server-node`
   * imports it).
   * @param env - The variables, `process.env` by default.
   * @returns The platforms warned of.
   */
  check(env?: PlatformEnv): readonly PlatformEntry[];
}

class PlatformCheckImpl implements PlatformCheck {
  find(id: string): PlatformEntry | undefined {
    return platformCatalog.find((p) => p.id === id);
  }

  // The variables are the platform's, not config: whether one is set is what shows the platform,
  // as DEPLOY_ENV shows the deployment to @leyyo/core.
  detect(env: PlatformEnv = process.env): readonly PlatformEntry[] {
    return platformCatalog.filter(
      (p) => p.variable !== undefined && (env[p.variable] ?? '') !== '',
    );
  }

  isPresetApplied(id: string): boolean {
    return presetMarks.has(id);
  }

  check(env: PlatformEnv = process.env): readonly PlatformEntry[] {
    const missing = this.detect(env).filter(
      (p) => p.preset !== undefined && !presetMarks.has(p.id),
    );
    for (const platform of missing) {
      const module = platform.preset?.module ?? '';
      developerWarnings.warn(
        'leyyo.platform.preset.missing',
        `${platform.name} is seen (${platform.variable ?? ''}), but ${module} is not imported`,
        {
          platform: platform.id,
          variable: platform.variable,
          preset: module,
          hint: `${platform.name} puts a proxy in front of the application, which writes the client's address into a header of its own; without its preset @leyyo/caller-ip does not read that header, and the caller of every call is the proxy.`,
          fix: `Import the preset once in the entry module (import '${module}';), and set CALLER_IP_TRUSTED_PROXIES to the address the proxy connects from: ${platform.name} publishes no range, so the preset trusts none.`,
        },
      );
    }
    return missing;
  }
}

/** The platform the application runs on: `platformCheck.detect()`, `platformCheck.check()`. */
export const platformCheck: PlatformCheck = new PlatformCheckImpl();
