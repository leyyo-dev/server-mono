// The editor entry of `@leyyo/server` (`"leyyo": { "editor" }`), loaded by `@leyyo/cli-ts` inside
// the editor's tsserver. It imports no code of its own package and no `typescript`: it works on
// the `ts` of the language service it is handed, so loading it costs nothing at runtime.
import path from 'node:path';
import type ts from 'typescript';
import type {
  EditorContext,
  EditorDiagnostic,
  EditorEdit,
  EditorEntry,
  EditorFix,
  EditorSpan,
  TypeScript,
} from '@leyyo/cli-ts';

/** The package `@Controller` comes from; a decorator is known by its package (`prd.4.4`). */
const SERVER_MODULE = '@leyyo/server';
/** The package of `@HttpApi` and the route decorators. */
const CONTRACT_MODULE = '@leyyo/common-http';
/** The package of `@Input`. */
const CORE_MODULE = '@leyyo/core';
/** The route decorators of `@leyyo/common-http` and their methods. */
const ROUTE_METHODS: Readonly<Record<string, string>> = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
  Head: 'HEAD',
  Options: 'OPTIONS',
};
/** How far a controller's base classes are followed to its contract. */
const MAX_DEPTH = 8;

/** The rules of the diagnostics. */
const RULES = {
  /** A route method of the contract that the controller does not override. */
  method: 'leyyo.http.contract-method',
  /** An override that gives its method another route than the contract. */
  route: 'leyyo.http.contract-route',
  /** A `@Path` field of a route's input without its `:param`, or a `:param` no field reads. */
  pathParam: 'leyyo.http.path-param',
} as const;

/** A class declaration or expression of the language service. */
type ClassNode = ts.ClassDeclaration | ts.ClassExpression;

/** A route method of a contract. */
interface ContractMethod {
  readonly name: string;
  readonly node: ts.MethodDeclaration;
  /** `GET /orders/filter`, with the base path of `@HttpApi`; empty in a declaration file. */
  readonly routes: readonly string[];
}

/** A `@Controller` class that extends a contract. */
interface Served {
  readonly node: ClassNode;
  readonly name: string;
  /** The heritage expression in the controller's file (`OrdersApi`). */
  readonly heritage: ts.Expression;
  readonly contractName: string;
  /** The base path of the contract's `@HttpApi`. */
  readonly basePath: string;
  /** The route methods of the contract and the contracts above it. */
  readonly methods: readonly ContractMethod[];
  /** The members the controller and the classes between it and the contract declare. */
  readonly declared: ReadonlySet<string>;
}

/** A finding of the file, with what its fix needs. */
interface Finding {
  readonly diagnostic: EditorDiagnostic;
  readonly served: Served;
  readonly method: ContractMethod;
  /** The route decorators of the override (`leyyo.http.contract-route`). */
  readonly decorators: readonly ts.Decorator[];
}

/** The named and namespace imports of one module in a file. */
interface ModuleImports {
  /** Local name → imported name. */
  readonly names: ReadonlyMap<string, string>;
  readonly namespaces: ReadonlySet<string>;
}

/** The imports a stub needs: per module, the names (`X` or `X as Y`) and whether they are types. */
type NeededImports = Map<string, { names: Set<string>; isType: boolean }>;

/**
 * The editor features of the HTTP server, an entry of `@leyyo/cli-ts`:
 * - `leyyo.http.contract-method`: a `@Controller` extends its contract (`@HttpApi`) but does not
 *   override one of its route methods, which then answers with `leyyo.http.not-implemented`; the
 *   fix adds the method with the contract's signature, its body a `DeveloperError` with a TODO;
 * - `leyyo.http.contract-route`: an override declares another route than the contract's, so the
 *   server serves a route the clients and the API document do not know; the fix removes it;
 * - `leyyo.http.path-param`: a `@Path()` field of a route's input whose `:param` the route path
 *   lacks (a renamed field), or a `:param` no field reads; the start closes such a route
 *   (`leyyo.server.route.param.unknown`, `.unread`) and it answers 500 (nvl-1039).
 */
class EditorImpl implements EditorEntry {
  readonly name = SERVER_MODULE;

  diagnostics(context: EditorContext): readonly EditorDiagnostic[] {
    return [...this._findings(context).map((f) => f.diagnostic), ...this._pathParams(context)];
  }

  /**
   * The routes of the file whose path and input disagree on a path parameter: the input is the
   * class of `@Input(X)` or of the method's first parameter, its `@Path()` fields its own and
   * inherited ones. An input not named by a class is not checked, nor a path that is not a
   * literal; a `:param` is said unread only when no field of the input comes from a declaration
   * file.
   */
  private _pathParams(context: EditorContext): EditorDiagnostic[] {
    const { ts, sourceFile, program } = context;
    if (
      context.pkg === undefined ||
      /\.(test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/.test(sourceFile.fileName) ||
      !sourceFile.text.includes(CONTRACT_MODULE)
    ) {
      return [];
    }
    const routeNames = this._importsOf(ts, sourceFile, CONTRACT_MODULE);
    const coreNames = this._importsOf(ts, sourceFile, CORE_MODULE);
    const serverNames = this._importsOf(ts, sourceFile, SERVER_MODULE);
    const checker = program.getTypeChecker();
    const found: EditorDiagnostic[] = [];
    const visit = (node: ts.Node): void => {
      const basePath = ts.isClassDeclaration(node)
        ? (this._basePathOf(ts, node) ?? this._controllerPathOf(ts, node, serverNames))
        : undefined;
      if (ts.isClassDeclaration(node) && basePath !== undefined) {
        const owner = node.name?.text ?? 'class';
        for (const member of node.members) {
          const decorators = ts.isMethodDeclaration(member)
            ? this._routeDecorators(ts, member, routeNames)
            : [];
          const input =
            decorators.length === 0 || !ts.isMethodDeclaration(member)
              ? undefined
              : this._pathFieldsOf(ts, checker, member, coreNames);
          if (input === undefined) {
            continue;
          }
          const { fields, isComplete } = input;
          const where = `${owner}.${this._memberName(ts, member) ?? '?'}`;
          for (const { decorator, name } of decorators) {
            const route = this._routeOf(ts, decorator, name, basePath);
            if (route === undefined) {
              continue;
            }
            const params = route
              .slice(route.indexOf(' ') + 1)
              .split('/')
              .filter((part) => part.startsWith(':'))
              .map((part) => part.slice(1));
            const unknown = fields.filter((f) => !params.includes(f));
            const unread = isComplete ? params.filter((p) => !fields.includes(p)) : [];
            // A renamed field is both: said once, at the field it reads, with the parameter left.
            const left = unread.length === 0 ? '' : ` (it has :${unread.join(', :')})`;
            const messages = [
              ...unknown.map(
                (f) =>
                  `${where} reads the path parameter ${f}, but ${route} has no :${f}${left}: the start closes the route and it answers 500`,
              ),
              ...(unknown.length > 0 ? [] : unread).map(
                (p) =>
                  `${route} has :${p}, but no @Path() field of the input of ${where} reads it: the start closes the route and it answers 500`,
              ),
            ];
            for (const message of messages) {
              found.push({
                start: decorator.getStart(sourceFile),
                length: decorator.getWidth(sourceFile),
                rule: RULES.pathParam,
                severity: 'error',
                message,
              });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
  }

  /**
   * The base path of a controller without a contract, `@Controller({ path: '/bikes' })`: `''`
   * without the option, `undefined` when it is not a literal (a function of the config may hold
   * parameters the editor cannot see).
   */
  private _controllerPathOf(
    ts: TypeScript,
    node: ts.ClassDeclaration,
    serverNames: ModuleImports,
  ): string | undefined {
    const decorator = this._decorated(ts, node, serverNames, (n) => n === 'Controller');
    const call = decorator?.expression;
    const [options] = call !== undefined && ts.isCallExpression(call) ? call.arguments : [];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      return '';
    }
    const path = options.properties.find(
      (p) => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'path',
    );
    if (path === undefined) {
      return '';
    }
    return ts.isPropertyAssignment(path) && ts.isStringLiteralLike(path.initializer)
      ? path.initializer.text
      : undefined;
  }

  /**
   * The names of the `@Path()` fields of a route method's input: the class of `@Input(X)`, else of
   * its first parameter's type; `undefined` when the input is no class. `isComplete` is false
   * when a field comes from a declaration file (a base class of a package), whose decorators are
   * not there: such a field may read a `:param` the editor cannot see.
   */
  private _pathFieldsOf(
    ts: TypeScript,
    checker: ts.TypeChecker,
    method: ts.MethodDeclaration,
    coreNames: ModuleImports,
  ): { fields: string[]; isComplete: boolean } | undefined {
    const input = this._decorated(ts, method, coreNames, (n) => n === 'Input');
    const call = input?.expression;
    const [given] = call !== undefined && ts.isCallExpression(call) ? call.arguments : [];
    let type: ts.Type | undefined;
    if (given !== undefined) {
      if (!ts.isIdentifier(given) && !ts.isPropertyAccessExpression(given)) {
        return undefined;
      }
      const symbol = checker.getSymbolAtLocation(given);
      const target =
        symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      if (target === undefined || (target.flags & ts.SymbolFlags.Class) === 0) {
        return undefined;
      }
      type = checker.getDeclaredTypeOfSymbol(target);
    } else {
      const annotation = method.parameters[0]?.type;
      if (annotation === undefined || !ts.isTypeReferenceNode(annotation)) {
        return undefined;
      }
      type = checker.getTypeFromTypeNode(annotation);
      if (((type.getSymbol()?.flags ?? 0) & ts.SymbolFlags.Class) === 0) {
        return undefined;
      }
    }
    const fields: string[] = [];
    let isComplete = true;
    for (const property of type.getProperties()) {
      const declaration = property.valueDeclaration;
      if (declaration === undefined || declaration.getSourceFile().isDeclarationFile) {
        isComplete = false;
        continue;
      }
      const imports = this._importsOf(ts, declaration.getSourceFile(), CONTRACT_MODULE);
      if (this._decorated(ts, declaration, imports, (n) => n === 'Path') !== undefined) {
        fields.push(property.getName());
      }
    }
    return { fields, isComplete };
  }

  fixes(context: EditorContext, span: EditorSpan): readonly EditorFix[] {
    const findings = this._findings(context).filter((f) => this._overlaps(f.diagnostic, span));
    const fixes: EditorFix[] = [];
    const missing = findings.filter((f) => f.diagnostic.rule === RULES.method);
    for (const finding of missing) {
      fixes.push(
        this._stubFix(context, finding.served, [finding.method], {
          name: 'leyyo-http-contract-method',
          description: `Add ${finding.served.name}.${finding.method.name} of ${finding.served.contractName}`,
        }),
      );
    }
    const [first] = missing;
    if (first !== undefined && missing.length > 1) {
      fixes.push(
        this._stubFix(
          context,
          first.served,
          missing.map((f) => f.method),
          {
            name: 'leyyo-http-contract-methods',
            description: `Add the ${String(missing.length)} missing methods of ${first.served.contractName}`,
          },
        ),
      );
    }
    for (const finding of findings.filter((f) => f.diagnostic.rule === RULES.route)) {
      fixes.push(this._routeFix(context, finding));
    }
    return fixes;
  }

  /** The findings of the file: one per missing method, one per override with another route. */
  private _findings(context: EditorContext): Finding[] {
    const { ts, sourceFile, pkg } = context;
    if (
      pkg === undefined ||
      /\.(test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/.test(sourceFile.fileName) ||
      !sourceFile.text.includes(SERVER_MODULE)
    ) {
      return [];
    }
    const controllerNames = this._importsOf(ts, sourceFile, SERVER_MODULE);
    if (controllerNames.names.size === 0 && controllerNames.namespaces.size === 0) {
      return [];
    }
    const routeNames = this._importsOf(ts, sourceFile, CONTRACT_MODULE);
    const findings: Finding[] = [];
    const visit = (node: ts.Node): void => {
      const decorator =
        ts.isClassDeclaration(node) || ts.isClassExpression(node)
          ? this._decorated(ts, node, controllerNames, (n) => n === 'Controller')
          : undefined;
      if (decorator !== undefined && (ts.isClassDeclaration(node) || ts.isClassExpression(node))) {
        const call = decorator.expression;
        const hasOptions = ts.isCallExpression(call) && call.arguments.length > 0;
        const served = this._servedOf(context, node, hasOptions);
        if (served !== undefined) {
          findings.push(...this._missing(ts, sourceFile, served));
          findings.push(...this._rerouted(ts, sourceFile, served, routeNames));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return findings;
  }

  /** The contract methods the controller does not declare, at the controller's name. */
  private _missing(ts: TypeScript, sourceFile: ts.SourceFile, served: Served): Finding[] {
    const at = served.node.name ?? served.node;
    const span = { start: at.getStart(sourceFile), length: at.getWidth(sourceFile) };
    if (ts.isClassExpression(served.node) && served.node.name === undefined) {
      // An anonymous class: mark the `class` keyword only.
      span.length = 'class'.length;
    }
    return served.methods
      .filter((m) => !served.declared.has(m.name))
      .map((method) => ({
        diagnostic: {
          ...span,
          rule: RULES.method,
          severity: 'warning' as const,
          message: `${served.name} does not serve ${served.contractName}.${method.name}${this._routesText(method.routes)}: a call answers with leyyo.http.not-implemented`,
        },
        served,
        method,
        decorators: [],
      }));
  }

  /** The overrides whose route decorators give another route than the contract's. */
  private _rerouted(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    served: Served,
    routeNames: ModuleImports,
  ): Finding[] {
    const findings: Finding[] = [];
    for (const member of served.node.members) {
      const name = ts.isMethodDeclaration(member) ? this._memberName(ts, member) : undefined;
      const method = served.methods.find((m) => m.name === name);
      if (method === undefined || method.routes.length === 0) {
        continue;
      }
      const decorators = this._routeDecorators(ts, member, routeNames);
      const own = decorators.map((d) => this._routeOf(ts, d.decorator, d.name, served.basePath));
      const [first] = decorators;
      const last = decorators.at(-1);
      if (
        first === undefined ||
        last === undefined ||
        this._sameRoutes(
          own.map((r) => r ?? '?'),
          method.routes,
        )
      ) {
        continue;
      }
      const start = first.decorator.getStart(sourceFile);
      findings.push({
        diagnostic: {
          start,
          length: last.decorator.getEnd() - start,
          rule: RULES.route,
          severity: 'warning',
          message: `${served.name}.${method.name} serves ${own.map((r) => r ?? '?').join(', ')}, its contract ${served.contractName} ${method.routes.join(', ')}: the clients and the API document call the contract's route`,
        },
        served,
        method,
        decorators: decorators.map((d) => d.decorator),
      });
    }
    return findings;
  }

  /**
   * The contract of a `@Controller` class: the first base class with `@HttpApi`, or a base class
   * of a declaration file (its decorators are not there) when `@Controller()` has no options.
   * `undefined` for a controller without a contract or whose base is a call (`EntityApi(Product)`).
   */
  private _servedOf(
    context: EditorContext,
    node: ClassNode,
    hasOptions: boolean,
  ): Served | undefined {
    const { ts, program } = context;
    const checker = program.getTypeChecker();
    const heritage = this._extendsOf(ts, node);
    if (heritage === undefined) {
      return undefined;
    }
    const declared = new Set(this._memberNames(ts, node));
    let current: ts.ClassDeclaration | undefined = this._classOf(ts, checker, heritage);
    for (let depth = 0; current !== undefined && depth < MAX_DEPTH; depth++) {
      const file = current.getSourceFile();
      const basePath = this._basePathOf(ts, current);
      const isDeclaration = file.isDeclarationFile && !hasOptions;
      if (basePath !== undefined || isDeclaration) {
        const contractName = current.name?.text ?? 'the contract';
        return {
          node,
          name: node.name?.text ?? 'The controller',
          heritage,
          contractName,
          basePath: basePath ?? '',
          methods: this._contractMethods(ts, checker, current),
          declared,
        };
      }
      this._memberNames(ts, current).forEach((n) => declared.add(n));
      const above = this._extendsOf(ts, current);
      current = above === undefined ? undefined : this._classOf(ts, checker, above);
    }
    return undefined;
  }

  /** The route methods of a contract and of the contracts it extends, the nearest first. */
  private _contractMethods(
    ts: TypeScript,
    checker: ts.TypeChecker,
    contract: ts.ClassDeclaration,
  ): ContractMethod[] {
    const methods: ContractMethod[] = [];
    let current: ts.ClassDeclaration | undefined = contract;
    for (let depth = 0; current !== undefined && depth < MAX_DEPTH; depth++) {
      const file = current.getSourceFile();
      const basePath = this._basePathOf(ts, current) ?? '';
      const routeNames = this._importsOf(ts, file, CONTRACT_MODULE);
      for (const member of current.members) {
        const name = ts.isMethodDeclaration(member) ? this._memberName(ts, member) : undefined;
        if (
          name === undefined ||
          !ts.isMethodDeclaration(member) ||
          methods.some((m) => m.name === name) ||
          this._isHidden(ts, member)
        ) {
          continue;
        }
        if (file.isDeclarationFile) {
          methods.push({ name, node: member, routes: [] });
          continue;
        }
        const routes = this._routeDecorators(ts, member, routeNames).map(
          (d) => this._routeOf(ts, d.decorator, d.name, basePath) ?? '?',
        );
        if (routes.length > 0) {
          methods.push({ name, node: member, routes });
        }
      }
      const above = this._extendsOf(ts, current);
      current = above === undefined ? undefined : this._classOf(ts, checker, above);
    }
    return methods;
  }

  /** The fix that adds `methods` to the controller, with the imports their signatures need. */
  private _stubFix(
    context: EditorContext,
    served: Served,
    methods: readonly ContractMethod[],
    named: { name: string; description: string },
  ): EditorFix {
    const { ts, sourceFile, program } = context;
    const checker = program.getTypeChecker();
    const node = served.node;
    const text = sourceFile.text;
    const classIndent = this._indentAt(text, node.getStart(sourceFile));
    const [firstMember] = node.members;
    const indent =
      firstMember === undefined
        ? `${classIndent}  `
        : this._indentAt(text, firstMember.getStart(sourceFile));
    const inScope = new Set(
      checker
        .getSymbolsInScope(node, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
        .map((s) => s.name),
    );
    const needed: NeededImports = new Map();
    const stubs = methods.map((m) =>
      this._stubOf(context, served, m, indent, inScope, needed).join('\n'),
    );
    if (!inScope.has('DeveloperError')) {
      this._need(needed, '@leyyo/core', 'DeveloperError', false);
    }
    const body = stubs.join('\n\n');
    const insert: EditorEdit =
      firstMember === undefined
        ? {
            start: node.members.pos,
            length: node.getEnd() - 1 - node.members.pos,
            newText: `\n${body}\n${classIndent}`,
          }
        : { start: node.members.end, length: 0, newText: `\n\n${body}` };
    return {
      ...named,
      changes: [
        {
          file: sourceFile.fileName,
          edits: [...this._importEdits(ts, sourceFile, needed), insert],
        },
      ],
    };
  }

  /** The lines of one stub, and the imports its signature needs added to `needed`. */
  private _stubOf(
    context: EditorContext,
    served: Served,
    method: ContractMethod,
    indent: string,
    inScope: ReadonlySet<string>,
    needed: NeededImports,
  ): string[] {
    const { ts, program } = context;
    const checker = program.getTypeChecker();
    const node = method.node;
    const contractFile = node.getSourceFile();
    const typeParams = new Set((node.typeParameters ?? []).map((p) => p.name.text));
    const typeText = (type: ts.TypeNode | undefined, of: ts.Node, isReturn: boolean): string => {
      if (type !== undefined) {
        this._typeNames(ts, type)
          .filter((id) => !typeParams.has(id.text) && !inScope.has(id.text))
          .forEach((id) => {
            this._importFor(context, served, contractFile, id, needed);
          });
        return type.getText(contractFile);
      }
      const signature = checker.getSignatureFromDeclaration(node);
      return isReturn && signature !== undefined
        ? checker.typeToString(checker.getReturnTypeOfSignature(signature), served.node)
        : checker.typeToString(checker.getTypeAtLocation(of), served.node);
    };
    const names: string[] = [];
    const params = node.parameters.map((p, index) => {
      const name = ts.isIdentifier(p.name) ? p.name.text : `arg${String(index + 1)}`;
      names.push(name);
      const rest = p.dotDotDotToken === undefined ? '' : '...';
      const optional = p.questionToken === undefined && p.initializer === undefined ? '' : '?';
      return `${rest}${name}${optional}: ${typeText(p.type, p, false)}`;
    });
    const generics =
      node.typeParameters === undefined
        ? ''
        : `<${node.typeParameters.map((p) => p.getText(contractFile)).join(', ')}>`;
    const returns = typeText(node.type, node, true);
    const where = `${served.name}.${method.name}`;
    const route = method.routes.length === 0 ? method.name : method.routes.join(', ');
    const inner = `${indent}  `;
    return [
      `${indent}/** Serves ${route} of ${served.contractName}. */`,
      `${indent}override ${method.name}${generics}(${params.join(', ')}): ${returns} {`,
      `${inner}// TODO: serve ${route}.`,
      `${inner}throw new DeveloperError('leyyo.http.not-implemented', '${where} is not written yet', {`,
      ...(names.length === 0 ? [] : [`${inner}  args: [${names.join(', ')}].length,`]),
      `${inner}  hint: 'A controller serves every route of its contract; this method was added without its code.',`,
      `${inner}  fix: 'Write the body of ${where}.',`,
      `${inner}});`,
      `${indent}}`,
    ];
  }

  /**
   * Adds the import of a type name the contract's signature uses: from the module the contract
   * file imports it from (a relative path made relative to the controller), or, when the contract
   * file declares it, from the module the controller imports the contract from.
   */
  private _importFor(
    context: EditorContext,
    served: Served,
    contractFile: ts.SourceFile,
    id: ts.Identifier,
    needed: NeededImports,
  ): void {
    const { ts, program, sourceFile } = context;
    const checker = program.getTypeChecker();
    const symbol = checker.getSymbolAtLocation(id);
    const declaration = symbol?.declarations?.[0];
    if (declaration === undefined) {
      return;
    }
    const importDecl = this._importDeclarationOf(ts, declaration);
    if (importDecl !== undefined && ts.isStringLiteral(importDecl.moduleSpecifier)) {
      const imported =
        ts.isImportSpecifier(declaration) && declaration.propertyName !== undefined
          ? `${declaration.propertyName.text} as ${id.text}`
          : id.text;
      const spec = importDecl.moduleSpecifier.text;
      const module = spec.startsWith('.')
        ? this._relative(
            sourceFile.fileName,
            path.resolve(path.dirname(declaration.getSourceFile().fileName), spec),
          )
        : spec;
      this._need(needed, module, imported, true);
      return;
    }
    if (declaration.getSourceFile() === contractFile) {
      const module = this._moduleOfName(ts, sourceFile, served.heritage);
      if (module !== undefined) {
        this._need(needed, module, id.text, true);
      }
    }
  }

  /** The import declaration an import specifier, clause or namespace belongs to. */
  private _importDeclarationOf(ts: TypeScript, node: ts.Node): ts.ImportDeclaration | undefined {
    const found = ts.findAncestor(node, ts.isImportDeclaration);
    return found !== undefined && ts.isImportDeclaration(found) ? found : undefined;
  }

  /**
   * Whether an import is `import type`: `phaseModifier` since TypeScript 6, `isTypeOnly` before
   * (the editor's TypeScript is the project's).
   */
  private _isTypeOnly(ts: TypeScript, clause: ts.ImportClause | undefined): boolean {
    const old = clause as { readonly isTypeOnly?: boolean } | undefined;
    return clause?.phaseModifier === ts.SyntaxKind.TypeKeyword || old?.isTypeOnly === true;
  }

  /** The module the file imports the leftmost name of `expression` from. */
  private _moduleOfName(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    expression: ts.Expression,
  ): string | undefined {
    let left = expression;
    while (ts.isPropertyAccessExpression(left)) {
      left = left.expression;
    }
    if (!ts.isIdentifier(left)) {
      return undefined;
    }
    for (const statement of sourceFile.statements) {
      const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
      const bindings = clause?.namedBindings;
      const isNamed =
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.some((e) => e.name.text === left.text);
      const isNamespace =
        bindings !== undefined &&
        ts.isNamespaceImport(bindings) &&
        bindings.name.text === left.text;
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        (isNamed || isNamespace || clause?.name?.text === left.text)
      ) {
        return statement.moduleSpecifier.text;
      }
    }
    return undefined;
  }

  /**
   * The edits that add `needed` to the file: into an import of the same module with named imports
   * (`type X` in a value import), else as a new import after the last one.
   */
  private _importEdits(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    needed: NeededImports,
  ): EditorEdit[] {
    const edits: EditorEdit[] = [];
    const lines: string[] = [];
    const imports = sourceFile.statements.filter(ts.isImportDeclaration);
    for (const [module, { names, isType }] of needed) {
      const existing = imports.find((s) => {
        const bindings = s.importClause?.namedBindings;
        return (
          ts.isStringLiteral(s.moduleSpecifier) &&
          s.moduleSpecifier.text === module &&
          bindings !== undefined &&
          ts.isNamedImports(bindings) &&
          (isType || !this._isTypeOnly(ts, s.importClause))
        );
      });
      const bindings = existing?.importClause?.namedBindings;
      if (existing !== undefined && bindings !== undefined && ts.isNamedImports(bindings)) {
        const isTypeOnly = this._isTypeOnly(ts, existing.importClause);
        const added = [...names].map((n) => (isType && !isTypeOnly ? `type ${n}` : n));
        const last = bindings.elements.at(-1);
        edits.push(
          last === undefined
            ? { start: bindings.getEnd() - 1, length: 0, newText: ` ${added.join(', ')} ` }
            : { start: last.getEnd(), length: 0, newText: `, ${added.join(', ')}` },
        );
        continue;
      }
      lines.push(`import ${isType ? 'type ' : ''}{ ${[...names].join(', ')} } from '${module}';`);
    }
    if (lines.length > 0) {
      const last = imports.at(-1);
      edits.push(
        last === undefined
          ? { start: 0, length: 0, newText: `${lines.join('\n')}\n` }
          : { start: last.getEnd(), length: 0, newText: `\n${lines.join('\n')}` },
      );
    }
    return edits;
  }

  /** The fix that removes the route decorators of an override, so the contract's route counts. */
  private _routeFix(context: EditorContext, finding: Finding): EditorFix {
    const { ts, sourceFile } = context;
    const edits = finding.decorators.map((decorator) => {
      const member = decorator.parent;
      const list: readonly ts.Node[] = ts.canHaveModifiers(member) ? (member.modifiers ?? []) : [];
      const next = list[list.indexOf(decorator) + 1];
      const named = ts.isMethodDeclaration(member) ? member.name : undefined;
      const start = decorator.getStart(sourceFile);
      const end = (next ?? named)?.getStart(sourceFile) ?? decorator.getEnd();
      return { start, length: end - start, newText: '' };
    });
    return {
      name: 'leyyo-http-contract-route',
      description: `Serve the route of ${finding.served.contractName}.${finding.method.name}: ${finding.method.routes.join(', ')}`,
      changes: [{ file: sourceFile.fileName, edits }],
    };
  }

  /** The named and namespace imports of `module` in a file (not type-only: decorators are values). */
  private _importsOf(ts: TypeScript, sourceFile: ts.SourceFile, module: string): ModuleImports {
    const names = new Map<string, string>();
    const namespaces = new Set<string>();
    for (const statement of sourceFile.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== module ||
        this._isTypeOnly(ts, statement.importClause)
      ) {
        continue;
      }
      const bindings = statement.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        namespaces.add(bindings.name.text);
      } else if (bindings !== undefined) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) {
            names.set(element.name.text, (element.propertyName ?? element.name).text);
          }
        }
      }
    }
    return { names, namespaces };
  }

  /** The imported name of the first decorator of `node` from `imports` that `accept` takes. */
  private _decorated(
    ts: TypeScript,
    node: ts.Node,
    imports: ModuleImports,
    accept: (importedName: string) => boolean,
  ): ts.Decorator | undefined {
    return this._decorators(ts, node).find((d) => {
      const name = this._decoratorName(ts, d, imports);
      return name !== undefined && accept(name);
    });
  }

  /** The route decorators of a member, with their imported names (`Get`, `Post`, ...). */
  private _routeDecorators(
    ts: TypeScript,
    node: ts.Node,
    imports: ModuleImports,
  ): { decorator: ts.Decorator; name: string }[] {
    return this._decorators(ts, node).flatMap((decorator) => {
      const name = this._decoratorName(ts, decorator, imports);
      return name !== undefined && name in ROUTE_METHODS ? [{ decorator, name }] : [];
    });
  }

  private _decorators(ts: TypeScript, node: ts.Node): readonly ts.Decorator[] {
    return ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
  }

  /** The imported name a decorator call is made with: `@Get()`, `@http.Get()`. */
  private _decoratorName(
    ts: TypeScript,
    decorator: ts.Decorator,
    imports: ModuleImports,
  ): string | undefined {
    const call = decorator.expression;
    const callee = ts.isCallExpression(call) ? call.expression : call;
    if (ts.isIdentifier(callee)) {
      return imports.names.get(callee.text);
    }
    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      imports.namespaces.has(callee.expression.text)
    ) {
      return callee.name.text;
    }
    return undefined;
  }

  /** The base path of a class with `@HttpApi('/orders')`; `undefined` without the decorator. */
  private _basePathOf(ts: TypeScript, node: ts.ClassDeclaration): string | undefined {
    const imports = this._importsOf(ts, node.getSourceFile(), CONTRACT_MODULE);
    const decorator = this._decorated(ts, node, imports, (n) => n === 'HttpApi');
    if (decorator === undefined) {
      return undefined;
    }
    return this._firstString(ts, decorator) ?? '';
  }

  /** `GET /orders/filter` of a route decorator; `undefined` when its path is not a literal. */
  private _routeOf(
    ts: TypeScript,
    decorator: ts.Decorator,
    name: string,
    basePath: string,
  ): string | undefined {
    const call = decorator.expression;
    const hasArgs = ts.isCallExpression(call) && call.arguments.length > 0;
    const given = this._firstString(ts, decorator);
    if (hasArgs && given === undefined) {
      return undefined;
    }
    const joined = `${basePath}/${given ?? ''}`.replaceAll(/\/+/g, '/').replace(/(.)\/$/, '$1');
    return `${ROUTE_METHODS[name] ?? name} ${joined}`;
  }

  /** The first argument of a decorator call when it is a string literal. */
  private _firstString(ts: TypeScript, decorator: ts.Decorator): string | undefined {
    const call = decorator.expression;
    const [first] = ts.isCallExpression(call) ? call.arguments : [];
    return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
  }

  /** The class an `extends` expression names, through imports; `undefined` for a call. */
  private _classOf(
    ts: TypeScript,
    checker: ts.TypeChecker,
    expression: ts.Expression,
  ): ts.ClassDeclaration | undefined {
    if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) {
      return undefined;
    }
    let symbol = checker.getSymbolAtLocation(expression);
    if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    return symbol?.declarations?.find((d) => ts.isClassDeclaration(d));
  }

  /** The expression of the `extends` clause of a class. */
  private _extendsOf(ts: TypeScript, node: ClassNode): ts.Expression | undefined {
    return node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
      ?.expression;
  }

  /** The names of the instance members a class declares. */
  private _memberNames(ts: TypeScript, node: ClassNode): string[] {
    return node.members.flatMap((m) => {
      const name =
        ts.isMethodDeclaration(m) || ts.isPropertyDeclaration(m) || ts.isGetAccessor(m)
          ? this._memberName(ts, m)
          : undefined;
      const isStatic = ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static;
      return name === undefined || isStatic !== 0 ? [] : [name];
    });
  }

  private _memberName(ts: TypeScript, member: ts.ClassElement): string | undefined {
    const name = member.name;
    return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name))
      ? name.text
      : undefined;
  }

  /** A static, private or protected member, which is no route. */
  private _isHidden(ts: TypeScript, member: ts.ClassElement): boolean {
    const flags = ts.getCombinedModifierFlags(member);
    return (
      (flags &
        (ts.ModifierFlags.Static | ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !==
        0 ||
      (member.name !== undefined && ts.isPrivateIdentifier(member.name))
    );
  }

  /** The leading identifiers of the type references in a type: `HttpList` and `OrderDto`. */
  private _typeNames(ts: TypeScript, type: ts.TypeNode): ts.Identifier[] {
    const found: ts.Identifier[] = [];
    const visit = (node: ts.Node): void => {
      let name: ts.EntityName | undefined;
      if (ts.isTypeReferenceNode(node)) {
        name = node.typeName;
      } else if (ts.isTypeQueryNode(node)) {
        name = node.exprName;
      }
      while (name !== undefined && ts.isQualifiedName(name)) {
        name = name.left;
      }
      if (name !== undefined && !found.some((f) => f.text === name.text)) {
        found.push(name);
      }
      ts.forEachChild(node, visit);
    };
    visit(type);
    return found;
  }

  private _need(needed: NeededImports, module: string, name: string, isType: boolean): void {
    const entry = needed.get(module) ?? { names: new Set<string>(), isType };
    entry.names.add(name);
    entry.isType = entry.isType && isType;
    needed.set(module, entry);
  }

  /** The specifier of `target` from the file `from`, with the target's extension kept. */
  private _relative(from: string, target: string): string {
    const relative = path.relative(path.dirname(from), target).split(path.sep).join('/');
    return relative.startsWith('.') ? relative : `./${relative}`;
  }

  /** The indentation of the line `position` is on. */
  private _indentAt(text: string, position: number): string {
    const lineStart = text.lastIndexOf('\n', position - 1) + 1;
    return /^[ \t]*/.exec(text.slice(lineStart, position))?.[0] ?? '';
  }

  private _routesText(routes: readonly string[]): string {
    return routes.length === 0 ? '' : ` (${routes.join(', ')})`;
  }

  /** Whether the routes of an override are the contract's, in any order. */
  private _sameRoutes(own: readonly string[], contract: readonly string[]): boolean {
    return own.length === contract.length && own.every((r) => contract.includes(r));
  }

  private _overlaps(a: EditorSpan, b: EditorSpan): boolean {
    return a.start <= b.start + b.length && b.start <= a.start + a.length;
  }
}

/**
 * The editor entry of `@leyyo/server`: the checks of a controller against its contract. Loaded by
 * `@leyyo/cli-ts` through `"leyyo": { "editor": { "entry": "./dist/editor.js" } }`.
 */
export const editor: EditorEntry = new EditorImpl();
