/** One link of a `Link` header. */
export interface WebLink {
  /** The target: a URI reference (`/infra/openapi.json`, `?limit=20&offset=40`). */
  readonly href: string;
  /** The relation type: `next`, `prev`, `service-desc`, ... */
  readonly rel: string;
  /** The media type of the target, when it is known: `application/json`. */
  readonly type?: string;
}

/**
 * Writes the `Link` header of an answer: one link as `<href>; rel="..."`, several joined into
 * the answer's own `Link` (any case) as a comma-separated list, never replacing it.
 * @see RFC 8288 3
 * @see RFC 9110 5.3
 */
export interface LinkHeader {
  /** One link: `</infra/openapi.json>; rel="service-desc"; type="application/json"`. */
  format(link: WebLink): string;
  /** The headers with `links` added to their `Link`; the same object without links. */
  add<V extends string | readonly string[]>(
    headers: Readonly<Record<string, V>>,
    links: readonly WebLink[],
  ): Readonly<Record<string, V | string>>;
}

class LinkHeaderImpl implements LinkHeader {
  format(link: WebLink): string {
    const type = link.type === undefined ? '' : `; type="${link.type}"`;
    return `<${link.href}>; rel="${link.rel}"${type}`;
  }

  add<V extends string | readonly string[]>(
    headers: Readonly<Record<string, V>>,
    links: readonly WebLink[],
  ): Readonly<Record<string, V | string>> {
    if (links.length === 0) {
      return headers;
    }
    const out: Record<string, V | string> = {};
    const values: string[] = [];
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'link') {
        values.push(...[value].flat());
      } else {
        out[name] = value;
      }
    }
    out['Link'] = [...values, ...links.map((l) => this.format(l))].join(', ');
    return out;
  }
}

/** The `Link` header of answers: `linkHeader.add(headers, [{ href, rel: 'next' }])`. */
export const linkHeader: LinkHeader = new LinkHeaderImpl();
