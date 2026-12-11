import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Fqn, NoInput, Output, provider, type HandlerContext } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Get, Post } from '@leyyo/common-http';
import {
  Controller,
  HTTP_REQUEST,
  httpServer,
  type HttpRequest,
  type HttpServerOptions,
  type HttpServerProvider,
} from '@leyyo/server';
import type { SuiteSender } from './server-suite.ts';

/**
 * The shared input fuzz tests (server-313): the same odd requests (inherited keys in queries and
 * bodies, odd headers, vendor media types, multipart edge cases, the case and the trailing slash
 * of a path) sent to every provider and their answers compared with one table, so a provider that
 * reads an input otherwise than the others is found by a test:
 * `inputSuite((http) => FastifyProvider.create().http(http).attach())`.
 *
 * The answers are the own reading of `@leyyo/server` (`parseQuery`, `readBody`, `HttpRouter`):
 * every key is an own property, `__proto__` and `constructor` too (the echo routes take no input,
 * so the input pipeline, which refuses a key that sets a prototype, never reads them); JSON media types (`+json` too) are parsed, text and XML are text,
 * anything else is bytes; paths are case-sensitive and a trailing `/` is ignored.
 */

/** What the echo routes answer about the request they got. */
interface Seen {
  /** The path as the handler sees it: as it came, context path included. */
  readonly path: string;
  readonly params: readonly (readonly [string, string])[];
  readonly query: readonly (readonly [string, unknown])[];
  readonly headers: readonly (readonly [string, string])[];
  readonly body: unknown;
  readonly files: readonly (readonly [string, readonly string[]])[];
  /** Whether a request changed the prototype of every object (`({}).polluted`). */
  readonly isPolluted: boolean;
}

/** The request of a call, as the handler sees it, made plain for the answer. */
function seenOf(request: HttpRequest | undefined): Seen {
  assert.ok(request !== undefined);
  return {
    path: request.path,
    params: Object.entries(request.params),
    query: Object.entries(request.query),
    // Only the headers the tests send, so the client's own ones never differ between providers.
    headers: Object.entries(request.headers)
      .filter(([name]) => name.startsWith('x-fuzz') || name === '__proto__')
      .sort(([a], [b]) => a.localeCompare(b)),
    body: bodyOf(request.body),
    files: Object.entries(request.files).map(([name, files]) => [
      name,
      files.map((f) => `${f.name}:${String(f.size)}:${f.type}`),
    ]),
    isPolluted: (Object.prototype as Record<string, unknown>)['polluted'] !== undefined,
  };
}

/** A body as plain data: its kind and its own entries, so a key `__proto__` shows. */
function bodyOf(body: unknown): unknown {
  if (body === undefined) {
    return { kind: 'none' };
  }
  if (body instanceof Uint8Array) {
    return { kind: 'bytes', size: body.length };
  }
  if (typeof body === 'string') {
    return { kind: 'text', text: body };
  }
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    return { kind: 'object', entries: Object.entries(body) };
  }
  return { kind: 'value', value: body };
}

/** The routes of the suite; every one answers what it got (`Seen`). */
@Controller({ path: '/fuzz' })
@Fqn('leyyo.server.testing.FuzzController')
class FuzzController {
  @Get('/echo')
  @NoInput()
  @Output('unknown')
  read(_input: unknown, ctx: HandlerContext): Seen {
    return seenOf(ctx.find(HTTP_REQUEST));
  }

  @Post('/echo')
  @NoInput()
  @Output('unknown')
  write(_input: unknown, ctx: HandlerContext): Seen {
    return seenOf(ctx.find(HTTP_REQUEST));
  }

  @Get('/items/:itemId')
  @NoInput()
  @Output('unknown')
  item(_input: unknown, ctx: HandlerContext): Seen {
    return seenOf(ctx.find(HTTP_REQUEST));
  }
}

/** Routes of a legacy API, matched in any case (server-26). */
@Controller({ path: '/legacy', isCaseInsensitive: true })
@Fqn('leyyo.server.testing.LegacyFuzzController')
class LegacyFuzzController {
  @Get('/items/:itemId')
  @NoInput()
  @Output('unknown')
  item(_input: unknown, ctx: HandlerContext): Seen {
    return seenOf(ctx.find(HTTP_REQUEST));
  }

  @Get('/items/all')
  @NoInput()
  @Output('unknown')
  all(_input: unknown, ctx: HandlerContext): Seen {
    return seenOf(ctx.find(HTTP_REQUEST));
  }
}

/** One request of a table and what every provider answers. */
interface FuzzCase {
  readonly name: string;
  readonly path: string;
  readonly init?: RequestInit;
  readonly status: number;
  /** A partial match of the JSON answer (`testMatch.like`). */
  readonly answer?: unknown;
}

const json = (body: string, type = 'application/json'): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': type },
  body,
});

const QUERIES: readonly FuzzCase[] = [
  {
    name: 'inherited keys are own keys',
    path: '/fuzz/echo?constructor=1&toString=2&__proto__=3&hasOwnProperty=4',
    status: 200,
    answer: {
      query: [
        ['constructor', '1'],
        ['toString', '2'],
        ['__proto__', '3'],
        ['hasOwnProperty', '4'],
      ],
      isPolluted: false,
    },
  },
  {
    name: 'a repeated key is a list, a key without a value is empty',
    path: '/fuzz/echo?a=1&a=2&b=&c',
    status: 200,
    answer: {
      query: [
        ['a', ['1', '2']],
        ['b', ''],
        ['c', ''],
      ],
    },
  },
  {
    name: 'brackets and dots are part of the key, never nesting',
    path: '/fuzz/echo?a[b]=1&c.d=2&e[]=3',
    status: 200,
    answer: {
      query: [
        ['a[b]', '1'],
        ['c.d', '2'],
        ['e[]', '3'],
      ],
    },
  },
  {
    name: 'percent-encoding and + are decoded; a malformed escape stays as it is',
    path: '/fuzz/echo?x=%E2%9C%93&y=a+b&z=%zz&=v',
    status: 200,
    answer: {
      query: [
        ['x', '✓'],
        ['y', 'a b'],
        ['z', '%zz'],
        ['', 'v'],
      ],
    },
  },
];

const BODIES: readonly FuzzCase[] = [
  {
    name: '__proto__ in a JSON body is an own key and pollutes nothing',
    path: '/fuzz/echo',
    init: json('{"__proto__":{"polluted":true},"a":1}'),
    status: 201,
    answer: {
      body: {
        kind: 'object',
        entries: [
          ['__proto__', { polluted: true }],
          ['a', 1],
        ],
      },
      isPolluted: false,
    },
  },
  {
    name: 'constructor.prototype in a JSON body is an own key',
    path: '/fuzz/echo',
    init: json('{"constructor":{"prototype":{"polluted":true}}}'),
    status: 201,
    answer: {
      body: { kind: 'object', entries: [['constructor', { prototype: { polluted: true } }]] },
      isPolluted: false,
    },
  },
  {
    name: 'a vendor +json media type is JSON',
    path: '/fuzz/echo',
    init: json('{"a":1}', 'application/vnd.velo+json; charset=utf-8'),
    status: 201,
    answer: { body: { kind: 'object', entries: [['a', 1]] } },
  },
  {
    name: 'a problem+json media type is JSON',
    path: '/fuzz/echo',
    init: json('{"a":1}', 'application/problem+json'),
    status: 201,
    answer: { body: { kind: 'object', entries: [['a', 1]] } },
  },
  {
    name: 'a JSON number is its value',
    path: '/fuzz/echo',
    init: json('42'),
    status: 201,
    answer: { body: { kind: 'value', value: 42 } },
  },
  {
    name: 'an empty JSON body is no body',
    path: '/fuzz/echo',
    init: json(''),
    status: 201,
    answer: { body: { kind: 'none' } },
  },
  {
    name: 'malformed JSON is 400',
    path: '/fuzz/echo',
    init: json('{"a":'),
    status: 400,
    answer: { name: 'leyyo.http.InvalidBodyError' },
  },
  {
    name: 'XML is text',
    path: '/fuzz/echo',
    init: json('<order id="1"/>', 'application/xml'),
    status: 201,
    answer: { body: { kind: 'text', text: '<order id="1"/>' } },
  },
  {
    name: 'a vendor +xml media type is text',
    path: '/fuzz/echo',
    init: json('<a/>', 'application/vnd.velo+xml'),
    status: 201,
    answer: { body: { kind: 'text', text: '<a/>' } },
  },
  {
    name: 'plain text is text',
    path: '/fuzz/echo',
    init: json('hi', 'text/plain; charset=utf-8'),
    status: 201,
    answer: { body: { kind: 'text', text: 'hi' } },
  },
  {
    name: 'any other media type is bytes',
    path: '/fuzz/echo',
    init: json('abc', 'application/octet-stream'),
    status: 201,
    answer: { body: { kind: 'bytes', size: 3 } },
  },
  {
    name: 'a url-encoded form keeps __proto__ as an own key and repeats as a list',
    path: '/fuzz/echo',
    init: json('__proto__=1&a=2&a=3', 'application/x-www-form-urlencoded'),
    status: 201,
    answer: {
      body: {
        kind: 'object',
        entries: [
          ['__proto__', '1'],
          ['a', ['2', '3']],
        ],
      },
      isPolluted: false,
    },
  },
];

const HEADERS: readonly FuzzCase[] = [
  {
    name: 'header names are lower case, empty and Latin-1 values kept, a __proto__ header dropped',
    path: '/fuzz/echo',
    init: {
      // As pairs: `__proto__` in an object literal would set its prototype, not a header. Node.js
      // drops a `__proto__` header (`rawHeaders` keeps it), so no provider ever sees it.
      headers: [
        ['X-FUZZ-UPPER', 'A'],
        ['x-fuzz-empty', ''],
        ['x-fuzz-latin', 'café'],
        ['x-fuzz-padded', '  padded  '],
        ['__proto__', '1'],
      ],
    },
    status: 200,
    answer: {
      headers: [
        ['x-fuzz-empty', ''],
        ['x-fuzz-latin', 'café'],
        ['x-fuzz-padded', 'padded'],
        ['x-fuzz-upper', 'A'],
      ],
      isPolluted: false,
    },
  },
];

/** A multipart form with the odd parts of the suite. */
function oddForm(): FormData {
  const form = new FormData();
  form.append('__proto__', 'x');
  form.append('a', '1');
  form.append('a', '2');
  form.append('empty', new File([], 'empty.txt', { type: 'text/plain' }));
  form.append('twice', new File(['1'], 'one.txt', { type: 'text/plain' }));
  form.append('twice', new File(['22'], 'two.txt', { type: 'text/plain' }));
  return form;
}

const MULTIPART: readonly FuzzCase[] = [
  {
    name: 'fields are own keys and repeat as lists; empty and repeated files are kept',
    path: '/fuzz/echo',
    init: { method: 'POST', body: oddForm() },
    status: 201,
    answer: {
      body: {
        kind: 'object',
        entries: [
          ['__proto__', 'x'],
          ['a', ['1', '2']],
        ],
      },
      files: [
        ['empty', ['empty.txt:0:text/plain']],
        ['twice', ['one.txt:1:text/plain', 'two.txt:2:text/plain']],
      ],
      isPolluted: false,
    },
  },
  {
    name: 'a form without a boundary is 400',
    path: '/fuzz/echo',
    init: json('a', 'multipart/form-data'),
    status: 400,
  },
  {
    name: 'a form that is not multipart is 400',
    path: '/fuzz/echo',
    init: json('garbage without parts', 'multipart/form-data; boundary=xyz'),
    status: 400,
  },
];

const PATHS: readonly FuzzCase[] = [
  { name: 'a trailing slash is ignored', path: '/fuzz/echo/', status: 200 },
  { name: 'paths are case-sensitive', path: '/FUZZ/echo', status: 404 },
  { name: 'a fixed part is case-sensitive', path: '/fuzz/Echo', status: 404 },
  {
    name: 'a path parameter is decoded, an encoded slash too',
    path: '/fuzz/items/a%2Fb%20c',
    status: 200,
    answer: { params: [['itemId', 'a/b c']] },
  },
  {
    name: 'a path parameter keeps its case and dots',
    path: '/fuzz/items/Report.v2.PDF',
    status: 200,
    answer: { params: [['itemId', 'Report.v2.PDF']] },
  },
  {
    name: 'a path parameter that is not valid percent-encoding is 400',
    path: '/fuzz/items/%E0%A4%A',
    status: 400,
  },
];

const LEGACY_PATHS: readonly FuzzCase[] = [
  {
    name: 'a fixed part matches in any case; a parameter and the query keep theirs',
    path: '/LEGACY/Items/AbC.PDF?Mode=X',
    status: 200,
    answer: {
      path: '/fuzz-suite/LEGACY/Items/AbC.PDF',
      params: [['itemId', 'AbC.PDF']],
      query: [['Mode', 'X']],
    },
  },
  {
    name: 'a fixed part still wins over a parameter in any case',
    path: '/legacy/ITEMS/ALL',
    status: 200,
    answer: { path: '/fuzz-suite/legacy/ITEMS/ALL', params: [] },
  },
  { name: 'a trailing slash is ignored', path: '/Legacy/items/7/', status: 200 },
  {
    name: 'another method of the path is 405',
    path: '/LEGACY/items/7',
    init: { method: 'DELETE' },
    status: 405,
  },
  { name: 'a route of another controller stays case-sensitive', path: '/fuzz/ECHO', status: 404 },
];

/**
 * Runs the input fuzz tests against a provider: over the network with `fetch`, or through `send`
 * for providers without a port (`serverSuite`'s sender).
 */
export function inputSuite(
  attach: (http: HttpServerOptions) => HttpServerProvider,
  send?: SuiteSender,
): void {
  let origin = '';
  let server: HttpServerProvider;

  /** Sends one case and checks its answer; the case's name labels a failure. */
  const check = async (fuzz: FuzzCase): Promise<void> => {
    const res =
      send === undefined
        ? await fetch(`${origin}/fuzz-suite${fuzz.path}`, fuzz.init)
        : await send(server, new Request(`http://function.test/fuzz-suite${fuzz.path}`, fuzz.init));
    const text = await res.text();
    assert.equal(res.status, fuzz.status, `${fuzz.name}: ${text}`);
    if (fuzz.answer !== undefined) {
      testMatch.like(JSON.parse(text), fuzz.answer, fuzz.name);
    }
  };

  beforeAll(async () => {
    server = attach({ port: 0, host: '127.0.0.1', contextPath: 'fuzz-suite' });
    httpServer.mount({ controllers: [FuzzController, LegacyFuzzController] });
    const address = await server.listen();
    origin = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
  });

  describe('input fuzz', () => {
    test('[server-t318] a query keeps every key as an own property, decodes once and never nests', async () => {
      for (const fuzz of QUERIES) {
        await check(fuzz);
      }
    });

    test('[server-t319] a body is read by its media type alike: JSON, vendor JSON, text, XML, bytes and forms', async () => {
      for (const fuzz of BODIES) {
        await check(fuzz);
      }
    });

    test('[server-t320] headers are lower case with their values as sent; a __proto__ header never arrives', async () => {
      for (const fuzz of HEADERS) {
        await check(fuzz);
      }
    });

    test('[server-t321] a multipart form keeps odd fields, empty and repeated files; a broken form is 400', async () => {
      for (const fuzz of MULTIPART) {
        await check(fuzz);
      }
    });

    test('[server-t322] paths are case-sensitive, a trailing slash is ignored, parameters are decoded once', async () => {
      for (const fuzz of PATHS) {
        await check(fuzz);
      }
    });

    test('[server-t377] a case-insensitive controller matches its fixed parts in any case; the handler sees the path as it came', async () => {
      for (const fuzz of LEGACY_PATHS) {
        await check(fuzz);
      }
    });
  });
}
