import { builtin, DeveloperError, registry, type AnyClass, type DecoratorDef } from '@leyyo/core';

/** Where a field of an input DTO is read from (server) or written to (client). */
export type HttpSource = 'path' | 'query' | 'header' | 'body' | 'upload';

/** Options of `@Upload`. */
export interface UploadOptions {
  /** The largest file the field takes; larger ones are answered with 413. */
  readonly maxSizeBytes?: number;
  /** Media types the field takes, e.g. `['image/png', 'image/jpeg']`; others are answered with 422. */
  readonly types?: readonly string[];
}

/** Options of a source decorator as stored. */
interface SourceOptions extends UploadOptions {
  readonly source: HttpSource;
  /** The header's name, for `@Header`. */
  readonly name?: string;
}

/** The source of one field of an input DTO. */
export interface FieldSource extends UploadOptions {
  readonly field: string;
  readonly source: HttpSource;
  /** The header (lower case) for `header`; the field itself for the others. */
  readonly key: string;
  /** Whether a decorator gave it; otherwise it follows the method (and the path parameters). */
  readonly isExplicit: boolean;
}

const HEADER = /^[A-Za-z0-9-]+$/;

function sourceDef(name: string): DecoratorDef<SourceOptions> {
  return builtin(`leyyo.http.${name}`, () =>
    registry.define<SourceOptions>({
      fqn: `leyyo.http.${name}`,
      targets: ['field', 'accessor'],
      category: 'field',
      tags: ['http', 'http-source'],
      validate: (options) => {
        if (options.name !== undefined && !HEADER.test(options.name)) {
          throw new DeveloperError(
            'leyyo.http.invalid-header',
            `@Header needs a header name such as 'Accept-Language', not '${options.name}'`,
            { header: options.name },
          );
        }
        if (
          options.maxSizeBytes !== undefined &&
          (!Number.isInteger(options.maxSizeBytes) || options.maxSizeBytes <= 0)
        ) {
          throw new DeveloperError(
            'leyyo.http.invalid-upload',
            '@Upload needs a positive maxSizeBytes',
            { maxSizeBytes: options.maxSizeBytes },
          );
        }
      },
    }),
  );
}

const defs = {
  path: sourceDef('Path'),
  query: sourceDef('Query'),
  header: sourceDef('Header'),
  body: sourceDef('Body'),
  upload: sourceDef('Upload'),
} as const;

// A field has one source.
const all = Object.values(defs);
all.forEach((def, index) => {
  def.conflicts(...all.slice(index + 1));
});

/** The field is a path parameter of the route (`/orders/:orderId` → `orderId`). */
export const Path = defs.path.factory(() => defs.path.decorate({ source: 'path' }));
/** The field is a query parameter. */
export const Query = defs.query.factory(() => defs.query.decorate({ source: 'query' }));
/** The field is a request header, by default the field's own name: `@Header('Accept-Language')`. */
export const Header = defs.header.factory((name?: string) =>
  defs.header.decorate(name === undefined ? { source: 'header' } : { source: 'header', name }),
);
/** The field is in the body (JSON, or a field of a multipart form). */
export const Body = defs.body.factory(() => defs.body.decorate({ source: 'body' }));
/**
 * The field is a file of a multipart form, under the field's name; its type is
 * `leyyo.http.HttpFile` (or a list of them).
 */
export const Upload = defs.upload.factory((options: UploadOptions = {}) =>
  defs.upload.decorate({ ...options, source: 'upload' }),
);

/** The sources the class's fields declare, by field. */
export function declaredSourcesOf(cls: AnyClass): ReadonlyMap<string, FieldSource> {
  const out = new Map<string, FieldSource>();
  for (const entry of registry.decoratorsOf(cls, { tags: ['http-source'] })) {
    if (entry.member === undefined) {
      continue;
    }
    const options = entry.options as SourceOptions;
    out.set(entry.member, {
      ...options,
      field: entry.member,
      key:
        options.source === 'header' ? (options.name ?? entry.member).toLowerCase() : entry.member,
      isExplicit: true,
    });
  }
  return out;
}
