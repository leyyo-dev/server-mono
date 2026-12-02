import { testResets } from '@leyyo/core';
import type { WebLink } from './link-header.ts';

/**
 * The links every answer of a route carries in its `Link` header, added by the packages that
 * serve something about the whole API: leyyo/doc-mono adds `rel="service-desc"` to each OpenAPI
 * document it serves, so a client finds the description of the API from any answer.
 * @see RFC 8288 3
 * @see RFC 8631 4.1
 */
export interface AnswerLinks {
  /** The links, in the order they were added. */
  readonly links: readonly WebLink[];
  /** Adds a link to every answer; the same `href` and `rel` again replaces it. */
  add(link: WebLink): void;
  /** Drops the links. Only for tests. */
  $testReset(): void;
}

class AnswerLinksImpl implements AnswerLinks {
  private _links: WebLink[] = [];

  get links(): readonly WebLink[] {
    return this._links;
  }

  add(link: WebLink): void {
    this._links = [...this._links.filter((l) => l.href !== link.href || l.rel !== link.rel), link];
  }

  $testReset(): void {
    this._links = [];
  }
}

/** The links of every answer: `answerLinks.add({ href, rel: 'service-desc' })`. */
export const answerLinks: AnswerLinks = new AnswerLinksImpl();

testResets.register('leyyo.http-server.answer-links', () => {
  answerLinks.$testReset();
});
