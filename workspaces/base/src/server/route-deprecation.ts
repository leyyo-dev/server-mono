import { deprecations, type AnyClass } from '@leyyo/core';

/**
 * The deprecation headers of a route (`@Deprecated` of `@leyyo/core` on its handler method or its
 * controller class), looked up once when the route is compiled and added to every answer of it.
 */
export interface RouteDeprecation {
  /**
   * The headers a route of the handler `member` of `cls` sends (`deprecations.toHeaders`):
   * `Deprecation`, `Sunset`, `Link: rel="successor-version"`. The method's `@Deprecated` wins over
   * the class's; empty when neither is deprecated or the deprecation has no days.
   */
  headersOf(cls: AnyClass, member: string): Readonly<Record<string, string>>;
  /**
   * The headers of an answer with the deprecation headers added, whatever the case of the names
   * the answer used: `Deprecation` and `Sunset` replace the answer's, `Link` joins the answer's own
   * `Link` as a comma-separated list (RFC 9110 5.3).
   * @see RFC 9745 2
   * @see RFC 8594 3
   * @see RFC 8288 3
   * @see RFC 9110 5.3
   */
  add(
    headers: Readonly<Record<string, string | readonly string[]>>,
    deprecation: Readonly<Record<string, string>>,
  ): Record<string, string | readonly string[]>;
}

class RouteDeprecationImpl implements RouteDeprecation {
  headersOf(cls: AnyClass, member: string): Readonly<Record<string, string>> {
    const options = deprecations.of(cls, member) ?? deprecations.of(cls);
    return options === undefined ? {} : deprecations.toHeaders(options);
  }

  add(
    headers: Readonly<Record<string, string | readonly string[]>>,
    deprecation: Readonly<Record<string, string>>,
  ): Record<string, string | readonly string[]> {
    const names = Object.keys(deprecation);
    if (names.length === 0) {
      return { ...headers };
    }
    const own = new Set(names.map((n) => n.toLowerCase()));
    const out: Record<string, string | readonly string[]> = {};
    const links: string[] = [];
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.toLowerCase();
      if (lower === 'link' && own.has('link')) {
        links.push(...[value].flat());
      } else if (!own.has(lower)) {
        out[name] = value;
      }
    }
    for (const [name, value] of Object.entries(deprecation)) {
      out[name] = name.toLowerCase() === 'link' ? [...links, value].join(', ') : value;
    }
    return out;
  }
}

/** The deprecation headers of a route: `routeDeprecation.headersOf(cls, member)`. */
export const routeDeprecation: RouteDeprecation = new RouteDeprecationImpl();
