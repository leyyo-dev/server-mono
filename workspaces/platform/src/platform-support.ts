// leyyo-define:literal
const ITEMS = ['supported', 'unsupported'] as const;
/** Whether Leyyo runs on a platform: through a package of its own, or not at all (with the reason). */
export type PlatformSupport = (typeof ITEMS)[number];
/** The supports of the catalog. */
export const PlatformSupportItems: readonly [PlatformSupport, ...PlatformSupport[]] = ITEMS;
