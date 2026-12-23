import { config, developerWarnings, packageGuard } from '@leyyo/core';
import { platformCatalog } from './catalog.ts';
import { presetMarks } from './preset-marks.ts';
import type { PlatformEntry, PlatformPreset } from './types.ts';

/**
 * The key of `@leyyo/caller-ip` every preset leaves to the deployment: the addresses the
 * platform's proxy connects from, the only ones the header of a preset is believed from.
 */
const TRUSTED_PROXIES = 'CALLER_IP_TRUSTED_PROXIES';

/** The package that reads the header a preset names; nothing else does. */
const HEADER_READER = '@leyyo/caller-ip';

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
   * The start check of the platforms found by `detect`; every finding is a developer warning, once
   * per platform, and nothing is stopped:
   * - `leyyo.platform.preset.missing`: the platform has a preset the application did not import,
   *   so its proxy's header is never read.
   * - `leyyo.platform.proxy.untrusted`: the preset is imported, but `CALLER_IP_TRUSTED_PROXIES` is
   *   not set (in `env`, nor filled in the loaded config). No platform publishes the addresses of
   *   its proxy, so no preset trusts one (decided by the user, 2026-12-23): until the deployment
   *   sets the key, the header is never believed and the address of every caller is the proxy's.
   * - `leyyo.platform.preset.unread`: the preset is imported, but `@leyyo/caller-ip`, the only
   *   reader of its header, is not loaded in this process.
   *
   * Runs once at the start of the application, whatever the number of its servers (a lifecycle
   * extension added when this package is imported; `@leyyo/server` imports it, so every server
   * package runs it).
   * @param env - The variables, `process.env` by default.
   * @returns The platforms warned of, each once.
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
    const warned: PlatformEntry[] = [];
    for (const platform of this.detect(env)) {
      if (platform.preset === undefined) {
        continue;
      }
      if (!presetMarks.has(platform.id)) {
        this._warnMissing(platform, platform.preset.module);
        warned.push(platform);
        continue;
      }
      const isTrusted = this._hasTrustedProxies(env);
      const isRead = packageGuard.has(HEADER_READER);
      if (!isTrusted) {
        this._warnUntrusted(platform, platform.preset);
      }
      if (!isRead) {
        this._warnUnread(platform, platform.preset);
      }
      if (!isTrusted || !isRead) {
        warned.push(platform);
      }
    }
    return warned;
  }

  /**
   * Whether the deployment named the proxies: the key is set in `env`, or the loaded config has a
   * value for it from any source (a file, a preset of the application).
   */
  private _hasTrustedProxies(env: PlatformEnv): boolean {
    if ((env[TRUSTED_PROXIES] ?? '') !== '') {
      return true;
    }
    return (
      config.isLoaded &&
      config.report().some((line) => line.key === TRUSTED_PROXIES && line.status === 'filled')
    );
  }

  private _warnMissing(platform: PlatformEntry, module: string): void {
    developerWarnings.warn(
      'leyyo.platform.preset.missing',
      `${platform.name} is seen (${platform.variable ?? ''}), but ${module} is not imported`,
      {
        platform: platform.id,
        variable: platform.variable,
        preset: module,
        hint: `${platform.name} puts a proxy in front of the application, which writes the client's address into a header of its own; without its preset ${HEADER_READER} does not read that header, and the address of every caller is the proxy's.`,
        fix: `Import the preset once in the entry module (import '${module}';), and set ${TRUSTED_PROXIES} to the address the proxy connects from: ${platform.name} publishes no range, so the preset trusts none, and until the key is set the address of every caller stays the proxy's.`,
      },
    );
  }

  private _warnUntrusted(platform: PlatformEntry, preset: PlatformPreset): void {
    developerWarnings.warn(
      'leyyo.platform.proxy.untrusted',
      `${platform.name} is seen (${platform.variable ?? ''}) and ${preset.module} is imported, but ${TRUSTED_PROXIES} is not set: the address of every caller is the proxy's`,
      {
        platform: platform.id,
        variable: platform.variable,
        preset: preset.module,
        key: TRUSTED_PROXIES,
        hint: `The preset only names the header ${platform.name}'s proxy writes the client's address into (${this._valuesOf(preset)}). That header is believed only from the addresses of ${TRUSTED_PROXIES}, and ${platform.name} publishes no address range of its proxy, so the preset trusts none: until the key is set the header is ignored and the address of every caller is the address of the proxy's connection.`,
        fix: `Set ${TRUSTED_PROXIES} in the deployment to the address or range the proxy connects from, as the application sees it (the peer of a request that came through the proxy), e.g. ${TRUSTED_PROXIES}=10.0.12.0/24. Never the whole private range of the platform: calls over its private network do not pass the proxy.`,
      },
    );
  }

  private _warnUnread(platform: PlatformEntry, preset: PlatformPreset): void {
    developerWarnings.warn(
      'leyyo.platform.preset.unread',
      `${preset.module} is imported, but ${HEADER_READER} is not loaded: nothing reads the header it names`,
      {
        platform: platform.id,
        preset: preset.module,
        reader: HEADER_READER,
        hint: `The preset gives ${this._valuesOf(preset)} to the config, and only ${HEADER_READER} reads these keys. Without it no code looks at the header of ${platform.name}'s proxy: the peer of every request is the proxy.`,
        fix: `Install ${HEADER_READER} and import it in the entry module, and set ${TRUSTED_PROXIES}; or remove the import of ${preset.module} when the application does not need the caller's address.`,
      },
    );
  }

  /** The values of a preset as text: `CALLER_IP_CLIENT_HEADER=Fly-Client-IP`. */
  private _valuesOf(preset: PlatformPreset): string {
    return Object.entries(preset.values)
      .map(([key, value]) => `${key}=${value}`)
      .join(', ');
  }
}

/** The platform the application runs on: `platformCheck.detect()`, `platformCheck.check()`. */
export const platformCheck: PlatformCheck = new PlatformCheckImpl();
