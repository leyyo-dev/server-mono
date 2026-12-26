import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import ts from 'typescript';
import type { EditorContext, EditorEdit, EditorEntry } from '@leyyo/cli-ts';
import { editor } from '@leyyo/server/editor';

const BASE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/**
 * The package of the files of a test: in memory, below this workspace, so `@leyyo/common-http`,
 * `@leyyo/core` and `@leyyo/server` resolve from its `node_modules` and a fixed file type-checks.
 */
const PKG_DIR = path.join(BASE, 'test', '.velo-catalog');

const API = [
  "import { Field } from '@leyyo/core';",
  "import { contract, Get, HttpApi, Path, Post, type HttpList } from '@leyyo/common-http';",
  "import type { BikeQuery } from './bike-query.ts';",
  '',
  'export class BikeIdDto {',
  "  @Path() @Field('leyyo.core.PlainText') bikeId!: string;",
  '}',
  '',
  'export class BikeDto {',
  "  @Field('leyyo.core.PlainText') id!: string;",
  '}',
  '',
  "@HttpApi('/bikes')",
  'export class BikesApi {',
  '  @Get()',
  '  list(input: BikeQuery): Promise<HttpList<BikeDto>> {',
  '    return contract(input);',
  '  }',
  '',
  "  @Get('/:bikeId')",
  '  one(input: BikeIdDto): Promise<BikeDto> {',
  '    return contract(input);',
  '  }',
  '',
  '  @Post()',
  '  create(input: BikeDto): Promise<BikeDto> {',
  '    return contract(input);',
  '  }',
  '}',
  '',
].join('\n');

const QUERY = [
  "import { PageQuery } from '@leyyo/common-http';",
  '',
  'export class BikeQuery extends PageQuery {}',
  '',
].join('\n');

/** The program of a language service over `files` (relative to `PKG_DIR`), in memory. */
interface Project {
  readonly ls: ts.LanguageService;
  file(name: string): string;
  context(name: string): EditorContext;
}

function projectOf(files: Readonly<Record<string, string>>): Project {
  const memory = new Map(Object.entries(files).map(([n, t]) => [path.join(PKG_DIR, n), t]));
  const read = (f: string): string | undefined =>
    memory.get(f) ?? (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined);
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [...memory.keys()],
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) => {
      const text = read(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => PKG_DIR,
    getCompilationSettings: () => ({
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      lib: ['lib.es2023.d.ts', 'lib.esnext.decorators.d.ts'],
      allowImportingTsExtensions: true,
      noImplicitOverride: true,
      noUnusedParameters: true,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: [],
      customConditions: ['@leyyo/server-mono'],
    }),
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => memory.has(f) || fs.existsSync(f),
    readFile: read,
    directoryExists: (d) => d.startsWith(PKG_DIR) || fs.existsSync(d),
    getDirectories: (...args) => ts.sys.getDirectories(...args),
    realpath: (f) => (memory.has(f) ? f : (ts.sys.realpath?.(f) ?? f)),
  };
  const ls = ts.createLanguageService(host);
  const file = (name: string): string => path.join(PKG_DIR, name);
  return {
    ls,
    file,
    context: (name) => {
      const program = ls.getProgram();
      const sourceFile = program?.getSourceFile(file(name));
      assert.ok(program !== undefined && sourceFile !== undefined);
      return {
        ts,
        program,
        sourceFile,
        pkg: {
          dir: PKG_DIR,
          name: '@velo/catalog',
          fqnPrefix: 'velo.catalog',
          json: { name: '@velo/catalog' },
        },
        log: () => undefined,
      };
    },
  };
}

/** `rule: message` of the diagnostics of a file. */
function findingsOf(entry: EditorEntry, context: EditorContext): string[] {
  return (entry.diagnostics?.(context) ?? []).map((d) => `${d.rule}: ${d.message}`);
}

function apply(text: string, edits: readonly EditorEdit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((t, e) => t.slice(0, e.start) + e.newText + t.slice(e.start + e.length), text);
}

/** The errors of TypeScript in a file. */
function errorsOf(project: Project, name: string): string[] {
  return project.ls
    .getSemanticDiagnostics(project.file(name))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

const CONTROLLER = [
  "import { Fqn } from '@leyyo/core';",
  "import { Controller } from '@leyyo/server';",
  "import { BikesApi, type BikeDto } from './bikes.api.ts';",
  '',
  "@Fqn('velo.catalog.BikesController')",
  '@Controller()',
  'export class BikesController extends BikesApi {',
  '  override create(input: BikeDto): Promise<BikeDto> {',
  '    return Promise.resolve(input);',
  '  }',
  '}',
  '',
].join('\n');

describe('a controller against its contract', () => {
  test('[server-t127] a route method of the contract the controller lacks is warned at its name', () => {
    const project = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/bikes.controller.ts': CONTROLLER,
    });
    const context = project.context('src/bikes.controller.ts');
    assert.deepEqual(findingsOf(editor, context), [
      'leyyo.http.contract-method: BikesController does not serve BikesApi.list (GET /bikes): a call answers with leyyo.http.not-implemented',
      'leyyo.http.contract-method: BikesController does not serve BikesApi.one (GET /bikes/:bikeId): a call answers with leyyo.http.not-implemented',
    ]);
    const [first] = editor.diagnostics?.(context) ?? [];
    assert.equal(first?.severity, 'warning');
    assert.equal(
      CONTROLLER.slice(first.start, first.start + first.length),
      'BikesController',
      'at the class name',
    );
    // The contract itself, and a test file, are not checked.
    assert.deepEqual(findingsOf(editor, project.context('src/bikes.api.ts')), []);
  });

  test('[server-t128] the fix adds the method with the contract signature and its imports', () => {
    const project = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/bikes.controller.ts': CONTROLLER,
    });
    const context = project.context('src/bikes.controller.ts');
    const at = CONTROLLER.indexOf('BikesController extends');
    const fixes = editor.fixes?.(context, { start: at, length: 0 }, []) ?? [];
    assert.deepEqual(
      fixes.map((f) => f.description),
      [
        'Add BikesController.list of BikesApi',
        'Add BikesController.one of BikesApi',
        'Add the 2 missing methods of BikesApi',
      ],
    );
    const list = fixes[0]?.changes[0];
    assert.ok(list !== undefined);
    const fixed = apply(CONTROLLER, list.edits);
    assert.ok(fixed.includes("import { Fqn, DeveloperError } from '@leyyo/core';"));
    assert.ok(fixed.includes("import type { BikeQuery } from './bike-query.ts';"));
    assert.ok(fixed.includes("import type { HttpList } from '@leyyo/common-http';"));
    assert.ok(
      fixed.includes(
        [
          '  /** Serves GET /bikes of BikesApi. */',
          '  override list(input: BikeQuery): Promise<HttpList<BikeDto>> {',
          '    // TODO: serve GET /bikes.',
          "    throw new DeveloperError('leyyo.http.not-implemented', 'BikesController.list is not written yet', {",
          '      args: [input].length,',
        ].join('\n'),
      ),
      fixed,
    );
    // All of them at once: the file compiles and is clean.
    const all = fixes[2]?.changes[0];
    assert.ok(all !== undefined);
    const done = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/bikes.controller.ts': apply(CONTROLLER, all.edits),
    });
    assert.deepEqual(errorsOf(done, 'src/bikes.controller.ts'), []);
    assert.deepEqual(findingsOf(editor, done.context('src/bikes.controller.ts')), []);
  });

  test('[server-t129] an empty controller gets its methods between the braces', () => {
    const empty = [
      "import { Controller } from '@leyyo/server';",
      "import { BikesApi } from './bikes.api.ts';",
      '',
      '@Controller()',
      'export class BikesController extends BikesApi {}',
      '',
    ].join('\n');
    const project = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/bikes.controller.ts': empty,
    });
    const context = project.context('src/bikes.controller.ts');
    assert.equal(findingsOf(editor, context).length, 3);
    const at = empty.indexOf('BikesController');
    const all = (editor.fixes?.(context, { start: at, length: 0 }, []) ?? []).at(-1);
    assert.equal(all?.name, 'leyyo-http-contract-methods');
    const change = all.changes[0];
    assert.ok(change !== undefined);
    const fixed = apply(empty, change.edits);
    assert.ok(
      fixed.includes("import { BikesApi, type BikeDto, type BikeIdDto } from './bikes.api.ts';"),
    );
    assert.ok(fixed.endsWith('  }\n}\n'), fixed);
    const done = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/bikes.controller.ts': fixed,
    });
    assert.deepEqual(errorsOf(done, 'src/bikes.controller.ts'), []);
  });

  test('[server-t130] an override with another route is warned; the fix leaves the route to the contract', () => {
    const rerouted = [
      "import { Get, Post } from '@leyyo/common-http';",
      "import { Controller } from '@leyyo/server';",
      "import { BikesApi, type BikeDto, type BikeIdDto } from './bikes.api.ts';",
      "import type { BikeQuery } from './bike-query.ts';",
      "import type { HttpList } from '@leyyo/common-http';",
      '',
      '@Controller()',
      'export class BikesController extends BikesApi {',
      '  @Get()',
      '  override list(input: BikeQuery): Promise<HttpList<BikeDto>> {',
      '    return super.list(input);',
      '  }',
      '',
      "  @Post('/:bikeId/rent')",
      '  override one(input: BikeIdDto): Promise<BikeDto> {',
      '    return super.one(input);',
      '  }',
      '',
      '  override create(input: BikeDto): Promise<BikeDto> {',
      '    return Promise.resolve(input);',
      '  }',
      '}',
      '',
    ].join('\n');
    const project = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/bikes.controller.ts': rerouted,
    });
    const context = project.context('src/bikes.controller.ts');
    // The same route as the contract's is no finding.
    assert.deepEqual(findingsOf(editor, context), [
      "leyyo.http.contract-route: BikesController.one serves POST /bikes/:bikeId/rent, its contract BikesApi GET /bikes/:bikeId: the clients and the API document call the contract's route",
    ]);
    const [finding] = editor.diagnostics?.(context) ?? [];
    assert.ok(finding !== undefined);
    assert.equal(
      rerouted.slice(finding.start, finding.start + finding.length),
      "@Post('/:bikeId/rent')",
    );
    const [fix] = editor.fixes?.(context, finding, []) ?? [];
    assert.equal(fix?.description, 'Serve the route of BikesApi.one: GET /bikes/:bikeId');
    const change = fix.changes[0];
    assert.ok(change !== undefined);
    assert.ok(
      apply(rerouted, change.edits).includes(
        '  override one(input: BikeIdDto): Promise<BikeDto> {',
      ),
    );
    assert.ok(!apply(rerouted, change.edits).includes('@Post'));
  });

  test('[server-t131] what is not a controller of a contract is left alone', () => {
    const files = {
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      // A controller with its own base path and no contract.
      'src/health.controller.ts': [
        "import { Get } from '@leyyo/common-http';",
        "import { Controller } from '@leyyo/server';",
        '',
        "@Controller({ path: '/health' })",
        'export class HealthController {',
        '  @Get()',
        '  check(): string {',
        "    return 'ok';",
        '  }',
        '}',
        '',
      ].join('\n'),
      // A `Controller` of another package (prd.4.4).
      'src/other.controller.ts': [
        "import { Controller } from './controller.ts';",
        "import { BikesApi } from './bikes.api.ts';",
        '',
        '@Controller()',
        'export class OtherController extends BikesApi {}',
        '',
      ].join('\n'),
      'src/controller.ts': 'export const Controller = () => (c: unknown) => c;\n',
      // A test of the package.
      'src/bikes.controller.test.ts': [
        "import { Controller } from '@leyyo/server';",
        "import { BikesApi } from './bikes.api.ts';",
        '',
        '@Controller()',
        'export class Unserved extends BikesApi {}',
        '',
      ].join('\n'),
    };
    const project = projectOf(files);
    for (const name of [
      'src/health.controller.ts',
      'src/other.controller.ts',
      'src/bikes.controller.test.ts',
    ]) {
      assert.deepEqual(findingsOf(editor, project.context(name)), [], name);
    }
  });

  test('[server-t132] a base class between the controller and the contract serves methods too', () => {
    const project = projectOf({
      'src/bikes.api.ts': API,
      'src/bike-query.ts': QUERY,
      'src/base.controller.ts': [
        "import { BikesApi, type BikeDto } from './bikes.api.ts';",
        '',
        'export class BaseBikesController extends BikesApi {',
        '  override create(input: BikeDto): Promise<BikeDto> {',
        '    return Promise.resolve(input);',
        '  }',
        '}',
        '',
      ].join('\n'),
      'src/bikes.controller.ts': [
        "import { Controller } from '@leyyo/server';",
        "import { BaseBikesController } from './base.controller.ts';",
        '',
        '@Controller()',
        'export class BikesController extends BaseBikesController {}',
        '',
      ].join('\n'),
    });
    assert.deepEqual(
      findingsOf(editor, project.context('src/bikes.controller.ts')).map((f) =>
        f.replace(/ \(.*/, ''),
      ),
      [
        'leyyo.http.contract-method: BikesController does not serve BikesApi.list',
        'leyyo.http.contract-method: BikesController does not serve BikesApi.one',
      ],
    );
  });

  test('[server-t133] the package declares the entry where @leyyo/cli-ts looks for it', () => {
    const json = JSON.parse(fs.readFileSync(path.join(BASE, 'package.json'), 'utf8')) as {
      leyyo?: { editor?: { entry?: string } };
      exports: Record<string, { default?: string }>;
    };
    assert.equal(json.leyyo?.editor?.entry, './dist/editor.js');
    assert.equal(json.exports['./editor']?.default, './dist/editor.js');
    assert.equal(editor.name, '@leyyo/server');
  });

  test('[server-t134] a contract of a declaration file counts with all its methods, without routes', () => {
    const project = projectOf({
      'src/bikes-types.d.ts': [
        'export declare class RentalsApi {',
        '  list(): Promise<string[]>;',
        '  start(bikeId: string): Promise<string>;',
        '  private _secret(): void;',
        '}',
        '',
      ].join('\n'),
      'src/rentals.controller.ts': [
        "import { Controller } from '@leyyo/server';",
        "import { RentalsApi } from './bikes-types.js';",
        '',
        '@Controller()',
        'export class RentalsController extends RentalsApi {',
        '  override list(): Promise<string[]> {',
        '    return Promise.resolve([]);',
        '  }',
        '}',
        '',
        "@Controller({ path: '/rentals' })",
        'export class OwnController extends RentalsApi {}',
        '',
      ].join('\n'),
    });
    const context = project.context('src/rentals.controller.ts');
    assert.deepEqual(findingsOf(editor, context), [
      'leyyo.http.contract-method: RentalsController does not serve RentalsApi.start: a call answers with leyyo.http.not-implemented',
    ]);
    const [finding] = editor.diagnostics?.(context) ?? [];
    assert.ok(finding !== undefined);
    const [fix] = editor.fixes?.(context, finding, []) ?? [];
    const change = fix?.changes[0];
    assert.ok(change !== undefined);
    const text = context.sourceFile.text;
    assert.ok(
      apply(text, change.edits).includes(
        '  override start(bikeId: string): Promise<string> {\n    // TODO: serve start.',
      ),
    );
  });
});

describe('the path parameters of a route against its input', () => {
  const RESERVATIONS = [
    "import { Field, Input } from '@leyyo/core';",
    "import { contract, HttpApi, Path, Post, Get, PageQuery } from '@leyyo/common-http';",
    '',
    'export class BikeRef {',
    "  @Path() @Field('leyyo.core.PlainText') bike!: string;",
    '}',
    '',
    'export class ReserveDto extends BikeRef {',
    "  @Field('leyyo.core.PlainText') note!: string;",
    '}',
    '',
    'export class SlotsQuery extends PageQuery {',
    "  @Path() @Field('leyyo.core.PlainText') bikeId!: string;",
    '}',
    '',
    "@HttpApi('/bikes')",
    'export class ReservationsApi {',
    "  @Post('/:bikeId/reservations')",
    '  reserve(input: ReserveDto): Promise<void> {',
    '    return contract(input);',
    '  }',
    '',
    "  @Get('/:bikeId/slots')",
    '  @Input(SlotsQuery)',
    '  slots(input: SlotsQuery): Promise<void> {',
    '    return contract(input);',
    '  }',
    '',
    "  @Get('/:bikeId/:day')",
    '  day(input: SlotsQuery): Promise<void> {',
    '    return contract(input);',
    '  }',
    '}',
    '',
  ].join('\n');

  test('[server-t775] a renamed @Path() field, also an inherited one, is an error at the route decorator: the start would close the route', () => {
    const project = projectOf({ 'src/reservations.api.ts': RESERVATIONS });
    const context = project.context('src/reservations.api.ts');
    assert.deepEqual(findingsOf(editor, context), [
      'leyyo.http.path-param: ReservationsApi.reserve reads the path parameter bike, but POST /bikes/:bikeId/reservations has no :bike (it has :bikeId): the start closes the route and it answers 500',
    ]);
    const [finding] = editor.diagnostics?.(context) ?? [];
    assert.ok(finding !== undefined);
    assert.equal(finding.severity, 'error');
    assert.equal(
      RESERVATIONS.slice(finding.start, finding.start + finding.length),
      "@Post('/:bikeId/reservations')",
    );
  });

  test('[server-t776] a :param no field reads is said when every field of the input is in the sources; a base class of a package hides the fields it may have', () => {
    const own = RESERVATIONS.replace(
      'export class SlotsQuery extends PageQuery {',
      'export class SlotsQuery {',
    );
    const project = projectOf({ 'src/reservations.api.ts': own });
    assert.deepEqual(findingsOf(editor, project.context('src/reservations.api.ts')), [
      'leyyo.http.path-param: ReservationsApi.reserve reads the path parameter bike, but POST /bikes/:bikeId/reservations has no :bike (it has :bikeId): the start closes the route and it answers 500',
      'leyyo.http.path-param: GET /bikes/:bikeId/:day has :day, but no @Path() field of the input of ReservationsApi.day reads it: the start closes the route and it answers 500',
    ]);
  });

  test('[server-t777] matching routes, a path that is no literal, an input that is no class and a test file are left alone; the base path of @Controller({ path }) counts', () => {
    const project = projectOf({
      'src/fine.api.ts': [
        "import { Field, Input, toNode } from '@leyyo/core';",
        "import { contract, Get, HttpApi, Path } from '@leyyo/common-http';",
        '',
        "const PATH = '/:other';",
        '',
        'export class BikeIdDto {',
        "  @Path() @Field('leyyo.core.PlainText') bikeId!: string;",
        '}',
        '',
        "@HttpApi('/bikes')",
        'export class FineApi {',
        "  @Get('/:bikeId')",
        '  one(input: BikeIdDto): Promise<void> {',
        '    return contract(input);',
        '  }',
        '',
        '  @Get(PATH)',
        '  other(input: BikeIdDto): Promise<void> {',
        '    return contract(input);',
        '  }',
        '',
        "  @Get('/:bikeId/parts')",
        '  @Input(toNode(BikeIdDto))',
        '  parts(input: BikeIdDto): Promise<void> {',
        '    return contract(input);',
        '  }',
        '',
        "  @Get('/:bikeId/raw')",
        '  raw(input: { bikeId: string }): Promise<void> {',
        '    return contract(input);',
        '  }',
        '}',
        '',
      ].join('\n'),
      'src/reservations.api.test.ts': RESERVATIONS,
      'src/own.controller.ts': [
        "import { Field } from '@leyyo/core';",
        "import { Path, Post } from '@leyyo/common-http';",
        "import { Controller } from '@leyyo/server';",
        '',
        'export class ShopRef {',
        "  @Path() @Field('leyyo.core.PlainText') shop!: string;",
        '}',
        '',
        "@Controller({ path: '/shops/:shopId' })",
        'export class ShopsController {',
        "  @Post('/visits')",
        '  visit(input: ShopRef): Promise<void> {',
        '    return Promise.resolve(void input);',
        '  }',
        '}',
        '',
        '@Controller({ path: () => process.env.SHOPS ?? "" })',
        'export class LaterController {',
        "  @Post('/visits')",
        '  visit(input: ShopRef): Promise<void> {',
        '    return Promise.resolve(void input);',
        '  }',
        '}',
        '',
      ].join('\n'),
    });
    // The base path of a controller without a contract counts; one that is not a literal is left.
    assert.deepEqual(findingsOf(editor, project.context('src/own.controller.ts')), [
      'leyyo.http.path-param: ShopsController.visit reads the path parameter shop, but POST /shops/:shopId/visits has no :shop (it has :shopId): the start closes the route and it answers 500',
    ]);
    assert.deepEqual(findingsOf(editor, project.context('src/fine.api.ts')), []);
    assert.deepEqual(findingsOf(editor, project.context('src/reservations.api.test.ts')), []);
  });
});
