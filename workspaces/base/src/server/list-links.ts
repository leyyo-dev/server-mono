import type { WebLink } from './link-header.ts';

/** The paging of a list answer, as its `pagination` holds it. */
interface Paging {
  readonly limit?: unknown;
  readonly offset?: unknown;
  readonly total?: unknown;
  readonly more?: unknown;
}

/**
 * The `next` and `prev` links of a list answer (`{ items, pagination }`): the same address with
 * `offset` moved by `limit`, written as a query-only reference (`?limit=20&offset=40`), so it
 * resolves against the address the client used, whatever path a gateway put in front. The body
 * keeps its `pagination`; the links only add the way to the neighbors.
 * @see RFC 8288 3
 * @see RFC 3986 5.2
 */
export interface ListLinks {
  /**
   * The links of a list answer: `next` while records follow (`offset + limit < total`, or
   * `more`), `prev` after the first page; none for another body or a list that is not paged.
   * @param query The query of the request, by name.
   * @param body The body of the answer.
   */
  of(query: Readonly<Record<string, string | readonly string[]>>, body: unknown): WebLink[];
}

class ListLinksImpl implements ListLinks {
  of(query: Readonly<Record<string, string | readonly string[]>>, body: unknown): WebLink[] {
    const paging = this._pagingOf(body);
    if (paging === undefined) {
      return [];
    }
    const { limit, offset } = paging;
    const links: WebLink[] = [];
    const hasNext =
      typeof paging.total === 'number' ? offset + limit < paging.total : paging.more === true;
    if (hasNext) {
      links.push({ href: this._href(query, limit, offset + limit), rel: 'next' });
    }
    if (offset > 0) {
      links.push({ href: this._href(query, limit, Math.max(0, offset - limit)), rel: 'prev' });
    }
    return links;
  }

  /** The paging of a list body with a positive `limit` and an `offset`, else `undefined`. */
  private _pagingOf(
    body: unknown,
  ): { limit: number; offset: number; total?: unknown; more?: unknown } | undefined {
    if (
      typeof body !== 'object' ||
      body === null ||
      !Array.isArray((body as { items?: unknown }).items)
    ) {
      return undefined;
    }
    const given: unknown = (body as { pagination?: unknown }).pagination;
    if (typeof given !== 'object' || given === null) {
      return undefined;
    }
    const paging = given as Paging;
    const { limit, offset } = paging;
    if (typeof limit !== 'number' || limit <= 0 || typeof offset !== 'number' || offset < 0) {
      return undefined;
    }
    return { limit, offset, total: paging.total, more: paging.more };
  }

  /** The query of the request with `limit` and `offset` replaced, as a query-only reference. */
  private _href(
    query: Readonly<Record<string, string | readonly string[]>>,
    limit: number,
    offset: number,
  ): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      if (name === 'limit' || name === 'offset') {
        continue;
      }
      for (const one of [value].flat()) {
        params.append(name, one);
      }
    }
    params.append('limit', String(limit));
    params.append('offset', String(offset));
    return `?${params.toString()}`;
  }
}

/** The `next` / `prev` links of list answers: `listLinks.of(request.query, body)`. */
export const listLinks: ListLinks = new ListLinksImpl();
