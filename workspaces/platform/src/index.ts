// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
import './literals.ts';
import { lifecycleExtensions } from '@leyyo/core';
import { platformCheck } from './platform-check.ts';

export { platformCatalog } from './catalog.ts';
export { platformCheck, type PlatformCheck } from './platform-check.ts';
export { PlatformKindItems, type PlatformKind } from './platform-kind.ts';
export { PlatformSupportItems, type PlatformSupport } from './platform-support.ts';
export type { PlatformEntry, PlatformPreset } from './types.ts';

// At the start of the application, once whatever the number of its servers: a platform seen by its
// variable without its preset, with its preset but without trusted proxies, or with a preset no
// package reads is a developer warning. Imported by @leyyo/server, so every server package runs it
// without importing this package itself (server-34; decided by the user, 2026-12-23).
lifecycleExtensions.add({
  name: 'leyyo.platform.check',
  attach: () => {
    platformCheck.check();
    return () => undefined;
  },
});
