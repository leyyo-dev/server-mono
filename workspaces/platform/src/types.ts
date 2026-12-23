import type { PlatformKind } from './platform-kind.ts';
import type { PlatformSupport } from './platform-support.ts';

/**
 * The config a container platform's preset gives (`config.preset`), with the page of the
 * platform's own documentation the values come from. The values only name the headers the
 * platform's proxy writes; none of them names a trusted proxy range, since none of these platforms
 * publishes the addresses its proxy connects from (checked 2026-12-17).
 */
export interface PlatformPreset {
  /** The module that applies it: `@leyyo/platform/fly`. */
  readonly module: string;
  /** The keys and values given to `config.preset` (`CALLER_IP_CLIENT_HEADER`, ...). */
  readonly values: Readonly<Record<string, string>>;
  /** The page of the platform's documentation that backs the values. */
  readonly source: string;
}

/** A platform of the catalog: what it is, whether Leyyo runs there, and with which package. */
export interface PlatformEntry {
  /** The id of the platform, kebab case, also a keyword of `@leyyo/platform`: `fly`. */
  readonly id: string;
  /** The platform's own name: `Fly.io`. */
  readonly name: string;
  /** How it runs the application. */
  readonly kind: PlatformKind;
  /** Whether Leyyo runs there. */
  readonly support: PlatformSupport;
  /** The package an application runs there with; only for a supported platform. */
  readonly packageName?: string;
  /**
   * The environment variable the platform sets in every instance of the application, so its
   * presence shows the platform (`FLY_APP_NAME`); none when the platform sets none Leyyo can rely
   * on.
   */
  readonly variable?: string;
  /**
   * The deployment files of the platform that show it in a project folder (`fly.toml`), where its
   * variable is not set: what `leyyo doctor` looks for. None when the platform has no file of its
   * own.
   */
  readonly deployFiles?: readonly string[];
  /** The preset of its proxy headers, for a container platform with verified values. */
  readonly preset?: PlatformPreset;
  /** Why Leyyo does not run there; only for an unsupported platform. */
  readonly reason?: string;
  /** What to know when running there: what the deployment still sets, the limits. */
  readonly note?: string;
  /** The page of the platform's documentation the entry was checked against. */
  readonly docs: string;
}
