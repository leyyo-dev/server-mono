/**
 * Whether a browser may open a connection that upgrades from HTTP (a WebSocket, GraphQL over
 * WebSocket): the same rule for every transport of Leyyo that takes upgrades.
 * @see RFC 6455 4.2.2
 * @see RFC 6454
 */
export interface OriginCheck {
  /**
   * `origin` (its `Origin` header) is one of `allowed`, or, without a list, the origin of the
   * upgrade itself (`host`, its `Host` header, read with the origin's scheme, so a default port
   * written out matches). A client without `Origin` (not a browser) may.
   */
  isAllowed(
    origin: string | undefined,
    host: string | undefined,
    allowed: ReadonlySet<string> | undefined,
  ): boolean;
}

class OriginCheckImpl implements OriginCheck {
  isAllowed(
    origin: string | undefined,
    host: string | undefined,
    allowed: ReadonlySet<string> | undefined,
  ): boolean {
    if (origin === undefined) {
      return true;
    }
    if (allowed !== undefined) {
      return allowed.has(origin);
    }
    if (host === undefined) {
      return false;
    }
    try {
      const given = new URL(origin);
      return given.host === new URL(`${given.protocol}//${host}`).host;
    } catch {
      return false;
    }
  }
}

/** The origin check of the upgrades. */
export const originCheck: OriginCheck = new OriginCheckImpl();
