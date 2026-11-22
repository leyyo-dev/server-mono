import { typeRecords, type AnyClass } from '@leyyo/core';
import { sourcesOf, type FieldSource, type HttpRoute, type HttpSource } from '@leyyo/common-http';

/**
 * How the server builds the raw input of a route's handler, worked out once per route:
 * - `request`: the route has no input type (`@RawInput`, or a handler that takes none), so the
 *   handler gets the request as it is;
 * - `fields`: an object whose fields each have a source (a DTO class, or an interface or type
 *   alias with fields in `types.json`): a `:param` of the path by its name, else the query or the
 *   body by the method, a decorated field of a class from its own source;
 * - `value`: a type without recorded fields (`unknown`, a string, a union): the query or the body
 *   as it is, with the path parameters added by name when it is an object.
 */
export interface InputShape {
  readonly kind: 'request' | 'fields' | 'value';
  /** The source of every field, for `fields`; empty otherwise. */
  readonly sources: readonly FieldSource[];
  /** The name of the input type (a class name or an FQN), for messages; `undefined` for `request`. */
  readonly name: string | undefined;
}

/** The shape of the input of a route (server-314). */
export interface InputShapes {
  /**
   * The shape of the input of `route`.
   * @throws {DeveloperError} `leyyo.http.unknown-path-param` for a `@Path` field the path lacks.
   */
  of(route: HttpRoute, defaultSource: HttpSource): InputShape;
}

/** The name of a recorded type without its type arguments: `velo.Page<velo.Order>` → `velo.Page`. */
const BASE_NAME = /^[^<]+/;

class InputShapesImpl implements InputShapes {
  of(route: HttpRoute, defaultSource: HttpSource): InputShape {
    const cls: AnyClass | undefined = route.inputClass;
    if (cls !== undefined) {
      return { kind: 'fields', sources: sourcesOf(route, cls), name: cls.name };
    }
    const node = route.input;
    if (node === undefined) {
      return { kind: 'request', sources: [], name: undefined };
    }
    const fields = node.kind === 'ref' ? this._fieldsOf(node.name, new Set()) : undefined;
    if (fields === undefined || node.kind !== 'ref') {
      return { kind: 'value', sources: [], name: undefined };
    }
    return {
      kind: 'fields',
      sources: fields.map((field) => ({
        field,
        key: field,
        source: route.params.includes(field) ? 'path' : defaultSource,
        isExplicit: false,
      })),
      name: node.name,
    };
  }

  /**
   * The field names of a recorded type and of the types it extends; `undefined` when the type has
   * no record or its record has no fields (an alias of a union).
   */
  private _fieldsOf(fqn: string, seen: Set<string>): string[] | undefined {
    const name = BASE_NAME.exec(fqn)?.[0].trim() ?? fqn;
    if (seen.has(name)) {
      return [];
    }
    seen.add(name);
    const record = typeRecords.find(name);
    if (record === undefined || (record.fields === undefined && record.extends === undefined)) {
      return undefined;
    }
    const inherited = (record.extends ?? []).flatMap(
      (parent) => this._fieldsOf(parent, seen) ?? [],
    );
    return [...new Set([...inherited, ...Object.keys(record.fields ?? {})])];
  }
}

/** The shapes of route inputs. */
export const inputShapes: InputShapes = new InputShapesImpl();
