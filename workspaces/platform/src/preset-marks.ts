import { config, DeveloperError } from '@leyyo/core';
import { platformCatalog } from './catalog.ts';

/**
 * The presets applied in this process. Only the preset modules of this package apply them
 * (`@leyyo/platform/fly`, ...); `platformCheck` reads them.
 * @internal
 */
interface PresetMarks {
  /**
   * Gives the preset of a platform to `config.preset` (under every source, so the environment of
   * a deployment still wins) and marks it applied.
   * @throws {DeveloperError} `leyyo.platform.no-preset` for a platform of the catalog without one.
   */
  apply(id: string): void;
  /** Whether the preset of the platform was applied. */
  has(id: string): boolean;
}

class PresetMarksImpl implements PresetMarks {
  private readonly _applied = new Set<string>();

  apply(id: string): void {
    const preset = platformCatalog.find((p) => p.id === id)?.preset;
    if (preset === undefined) {
      throw new DeveloperError('leyyo.platform.no-preset', `Platform ${id} has no preset`, {
        platform: id,
        hint: 'Only the container platforms of platformCatalog with verified values have a preset.',
        fix: 'Import a preset module of @leyyo/platform that exists (fly, heroku, railway, render).',
      });
    }
    config.preset(preset.values);
    this._applied.add(id);
  }

  has(id: string): boolean {
    return this._applied.has(id);
  }
}

/**
 * The presets applied in this process.
 * @internal
 */
export const presetMarks: PresetMarks = new PresetMarksImpl();
