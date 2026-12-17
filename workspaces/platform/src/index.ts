// The guard first: a second copy fails before any of its code runs.
import './guard.ts';
import './literals.ts';
import { lifecycleExtensions } from '@leyyo/core';
import { platformCheck } from './platform-check.ts';

export { platformCatalog } from './catalog.ts';
export { platformCheck, type PlatformCheck } from './platform-check.ts';
export { PlatformKindItems, type PlatformKind } from './platform-kind.ts';
export { PlatformSupportItems, type PlatformSupport } from './platform-support.ts';
export type { PlatformEntry, PlatformPreset } from './types.ts';

// At the start of the application: a platform seen by its variable without its preset is a
// developer warning. Imported by @leyyo/server-node, so it runs without the application importing
// this package.
lifecycleExtensions.add({
  name: 'leyyo.platform.check',
  attach: () => {
    platformCheck.check();
    return () => undefined;
  },
});
