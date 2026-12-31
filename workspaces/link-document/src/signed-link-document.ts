import { DeveloperError } from '@leyyo/core';
import { signedLinks, type SignedLinkStore } from '@leyyo/server';
import {
  documentSignedLinkStore,
  type DocumentRef,
  type DocumentSignedLinkStoreOptions,
} from './document-signed-link-store.ts';

/** Where the marks of signed links live on `@leyyo/document`. */
export interface SignedLinkDocumentOptions extends DocumentSignedLinkStoreOptions {
  /**
   * The document store of `@leyyo/document`: its name in `documents`, a DI token or the object
   * (`prv.6.3`); resolved when the store first runs.
   */
  readonly document: DocumentRef;
}

/**
 * The setup of the store of signed links on `@leyyo/document`:
 * `SignedLinkDocument.create().configure({ document: 'main' }).attach()`; then the routes of
 * `@Signed({ once: true })` mark their links used in the collection `leyyo_signed_link_uses`.
 */
export class SignedLinkDocument {
  private _options: SignedLinkDocumentOptions | undefined;

  private constructor(private readonly _name: string) {}

  /** Starts the setup of the store of signed links of a name (`main` by default). */
  static create(name = 'main'): SignedLinkDocument {
    return new SignedLinkDocument(name);
  }

  /**
   * Names the document store, the collection and whether the store makes it when it opens.
   * @throws {DeveloperError} `leyyo.http.signed-link.document.configured` when called twice.
   */
  configure(options: SignedLinkDocumentOptions): this {
    if (this._options !== undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.document.configured',
        `The store ${this._name} of signed links is configured`,
        { name: this._name, fix: 'Call configure once per setup.' },
      );
    }
    this._options = options;
    return this;
  }

  /**
   * Adds the store to `signedLinks` (`signedLinks.attach(name, store)`); it opens on the first use.
   * @throws {DeveloperError} `leyyo.http.signed-link.document.not-configured` without
   * `configure`, and the errors of `signedLinks.attach`.
   */
  attach(): SignedLinkStore {
    const options = this._options;
    if (options === undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.document.not-configured',
        `The store ${this._name} of signed links names no document store`,
        {
          name: this._name,
          fix: `SignedLinkDocument.create('${this._name}').configure({ document: 'main' }).attach()`,
        },
      );
    }
    const { document, ...rest } = options;
    return signedLinks.attach(this._name, documentSignedLinkStore(document, rest));
  }
}
