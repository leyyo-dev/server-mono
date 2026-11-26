import { isIP } from 'node:net';

/** `[2001:db8::1]` or `[2001:db8::1]:443`. */
const BRACKETED_V6 = /^\[([^\]]+)\](?::\d{1,5})?$/;

/** `203.0.113.7:52311`. */
const V4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;

/**
 * The peer (`HttpRequest.peer`) of a function platform whose own front end takes the connection
 * and appends the address it saw to `X-Forwarded-For`: Azure Functions (App Service's front end),
 * Cloud Run functions (Google's front end) and an AWS Application Load Balancer (its default
 * `append` mode). The function never sees the socket of the client, and the entries left of the
 * last one may be the client's own; only the last one is the platform's.
 */
export interface PlatformPeer {
  /**
   * The right-most entry of `X-Forwarded-For` (the last of several headers joined with `,`),
   * without its port (`203.0.113.7:52311`, `[2001:db8::1]:443`); `undefined` without the header
   * or when that entry is not an IP address. Never an entry further left, which the client may
   * have written.
   * @param headers - The request's headers, names in lower case.
   */
  lastForwarded(headers: Readonly<Record<string, string>>): string | undefined;
}

class PlatformPeerImpl implements PlatformPeer {
  lastForwarded(headers: Readonly<Record<string, string>>): string | undefined {
    const value = headers['x-forwarded-for'];
    if (value === undefined) {
      return undefined;
    }
    const last = value.slice(value.lastIndexOf(',') + 1).trim();
    const address = BRACKETED_V6.exec(last)?.[1] ?? V4_WITH_PORT.exec(last)?.[1] ?? last;
    return isIP(address) === 0 ? undefined : address;
  }
}

/** The peer of a function platform, from the entry its front end appends. */
export const platformPeer: PlatformPeer = new PlatformPeerImpl();
