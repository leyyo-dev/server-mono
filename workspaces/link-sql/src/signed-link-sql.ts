import { DeveloperError } from '@leyyo/core';
import { signedLinks, type SignedLinkStore } from '@leyyo/server';
import {
  sqlSignedLinkStore,
  type SqlRef,
  type SqlSignedLinkStoreOptions,
} from './sql-signed-link-store.ts';

/** Where the marks of signed links live on `@leyyo/sql`. */
export interface SignedLinkSqlOptions extends SqlSignedLinkStoreOptions {
  /**
   * The SQL connection of `@leyyo/sql`: its name in `sqls`, a DI token or the object
   * (`prv.6.3`); resolved when the store first runs.
   */
  readonly sql: SqlRef;
}

/**
 * The setup of the store of signed links on `@leyyo/sql`:
 * `SignedLinkSql.create().configure({ sql: 'main' }).attach()`; then the routes of
 * `@Signed({ once: true })` mark their links used in the table `leyyo_signed_link_uses`.
 */
export class SignedLinkSql {
  private _options: SignedLinkSqlOptions | undefined;

  private constructor(private readonly _name: string) {}

  /** Starts the setup of the store of signed links of a name (`main` by default). */
  static create(name = 'main'): SignedLinkSql {
    return new SignedLinkSql(name);
  }

  /**
   * Names the SQL connection and whether the store makes its table when it opens.
   * @throws {DeveloperError} `leyyo.http.signed-link.sql.configured` when called twice.
   */
  configure(options: SignedLinkSqlOptions): this {
    if (this._options !== undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.sql.configured',
        `The store ${this._name} of signed links is configured`,
        { name: this._name, fix: 'Call configure once per setup.' },
      );
    }
    this._options = options;
    return this;
  }

  /**
   * Adds the store to `signedLinks` (`signedLinks.attach(name, store)`); it opens on the first use.
   * @throws {DeveloperError} `leyyo.http.signed-link.sql.not-configured` without `configure`, and
   * the errors of `signedLinks.attach`.
   */
  attach(): SignedLinkStore {
    const options = this._options;
    if (options === undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-link.sql.not-configured',
        `The store ${this._name} of signed links names no SQL connection`,
        {
          name: this._name,
          fix: `SignedLinkSql.create('${this._name}').configure({ sql: 'main' }).attach()`,
        },
      );
    }
    const { sql, ...rest } = options;
    return signedLinks.attach(this._name, sqlSignedLinkStore(sql, rest));
  }
}
