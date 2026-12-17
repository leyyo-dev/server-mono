// leyyo-define:literal
const ITEMS = ['function', 'edge', 'runtime', 'container'] as const;
/**
 * How a platform runs the application: `function` a function platform that hands it one call at a
 * time, `edge` a runtime in the network of a CDN, `runtime` a JavaScript runtime the application
 * starts itself, `container` a container or a server that listens on a port.
 */
export type PlatformKind = (typeof ITEMS)[number];
/** The kinds of platform of the catalog. */
export const PlatformKindItems: readonly [PlatformKind, ...PlatformKind[]] = ITEMS;
