import type { DoctorObservation } from "@latchmap/core/doctor-input";
import ts from "typescript";
import {
  inspectAuthentication,
  invalidAuthentication,
} from "./doctor-typescript.ts";
import {
  type SourceGap,
  type SourceObservation,
  type SourceScan,
  type SourceScanInput,
  SourceScanLimit,
  sourceSpans,
} from "./scan.ts";

const serverPackage = "@simplewebauthn/server";
const maxNodes = 100_000;
const maxDepth = 256;
const maxResults = 1024;
const maxAlgorithms = 256;

type ConfigPattern = Extract<
  SourceObservation,
  { kind: "configuration" }
>["pattern"];
type IdentifierField = Extract<
  SourceScanInput["fields"][number],
  { kind: "identifier" }
>;
type Issue = "unsupported-syntax" | "dynamic-value";
type Result<T> = { readonly value: T } | { readonly reason: Issue };
const unsupported = { reason: "unsupported-syntax" } as const;
const dynamic = { reason: "dynamic-value" } as const;

interface ParsedSource extends ts.SourceFile {
  readonly parseDiagnostics: readonly ts.Diagnostic[];
  readonly bindDiagnostics: readonly ts.Diagnostic[];
}

// Use the pinned compiler's diagnostics for one in-memory file. No Program,
// host, import resolution, or type checking is needed.
const compiler = ts as Omit<typeof ts, "createSourceFile"> & {
  createSourceFile(
    ...args: Parameters<typeof ts.createSourceFile>
  ): ParsedSource;
  bindSourceFile(file: ParsedSource, options: ts.CompilerOptions): void;
  getSetExternalModuleIndicator(
    options: ts.CompilerOptions,
  ): NonNullable<ts.CreateSourceFileOptions["setExternalModuleIndicator"]>;
};

interface Binding {
  readonly declaration?: ts.Identifier;
  readonly kind: "local" | "import" | "alias" | "namespace" | "ambiguous";
  readonly pattern?: ConfigPattern | undefined;
  readonly lexical?: true | undefined;
}

interface Scope {
  readonly parent: Scope | undefined;
  readonly variable: boolean;
  readonly strict: boolean;
  readonly names: Map<string, Binding>;
  dynamic: boolean;
}

const local = { kind: "local" } as const;
const lexical = { kind: "local", lexical: true } as const;

function configPattern(name: string): ConfigPattern | undefined {
  if (name === "generateRegistrationOptions") return "webauthn-offers";
  if (name === "verifyRegistrationResponse") return "verifier-allowlist";
  return undefined;
}

function createScope(
  parent: Scope | undefined,
  variable: boolean,
  strict = parent?.strict ?? false,
): Scope {
  return { parent, variable, strict, names: new Map(), dynamic: false };
}

function variableScope(scope: Scope): Scope {
  while (!scope.variable && scope.parent) scope = scope.parent;
  return scope;
}

function lookup(scope: Scope | undefined, name: string): Binding | undefined {
  for (; scope; scope = scope.parent) {
    const binding = scope.names.get(name);
    if (binding) return binding;
  }
  return undefined;
}

function uncertainScope(scope: Scope | undefined): boolean {
  for (; scope; scope = scope.parent) {
    if (scope.dynamic) return true;
  }
  return false;
}

function bind(
  scope: Scope,
  name: ts.BindingName,
  binding: Binding = local,
  depth = 0,
): void {
  if (depth > maxDepth) throw new SourceScanLimit();
  if (!ts.isIdentifier(name)) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element))
        bind(scope, element.name, binding, depth + 1);
    }
    return;
  }
  const previous = scope.names.get(name.text);
  scope.names.set(
    name.text,
    previous
      ? {
          kind: "ambiguous",
          pattern: previous.pattern ?? binding.pattern,
          lexical: previous.lexical || binding.lexical,
        }
      : { ...binding, declaration: name },
  );
}

function varConflict(
  scope: Scope,
  name: ts.BindingName,
): ts.Identifier | undefined {
  if (ts.isIdentifier(name)) {
    for (;;) {
      if (scope.names.get(name.text)?.lexical) return name;
      if (scope.variable || !scope.parent) return undefined;
      scope = scope.parent;
    }
  }
  for (const element of name.elements) {
    if (!ts.isBindingElement(element)) continue;
    const conflict = varConflict(scope, element.name);
    if (conflict) return conflict;
  }
  return undefined;
}

function validImportContext(
  node: ts.ImportDeclaration | ts.ImportEqualsDeclaration,
  parent: ts.Node | undefined,
  grandparent: ts.Node | undefined,
): boolean {
  if (parent && ts.isSourceFile(parent)) return true;
  if (
    !parent ||
    !ts.isModuleBlock(parent) ||
    !grandparent ||
    !ts.isModuleDeclaration(grandparent)
  )
    return false;
  return (
    ts.isStringLiteral(grandparent.name) ||
    (ts.isImportEqualsDeclaration(node) &&
      !ts.isExternalModuleReference(node.moduleReference))
  );
}

function bindImport(scope: Scope, node: ts.ImportDeclaration): void {
  const clause = node.importClause;
  if (!clause) return;
  const known =
    ts.isStringLiteral(node.moduleSpecifier) &&
    node.moduleSpecifier.text === serverPackage;
  if (clause.name)
    bind(scope, clause.name, known ? { kind: "namespace" } : local);
  const bindings = clause.namedBindings;
  if (!bindings) return;
  if (ts.isNamespaceImport(bindings)) {
    bind(scope, bindings.name, known ? { kind: "namespace" } : local);
    return;
  }
  for (const specifier of bindings.elements) {
    const pattern = known
      ? configPattern((specifier.propertyName ?? specifier.name).text)
      : undefined;
    bind(
      scope,
      specifier.name,
      pattern
        ? {
            kind:
              clause.isTypeOnly ||
              specifier.isTypeOnly ||
              specifier.propertyName ||
              node.attributes
                ? "alias"
                : "import",
            pattern,
          }
        : local,
    );
  }
}

function hasStrictDirective(
  statements: readonly ts.Statement[],
  file: ts.SourceFile,
): boolean {
  for (const statement of statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    )
      break;
    if (statement.expression.text === "use strict") {
      const literal = statement.expression.getText(file);
      if (literal === "'use strict'" || literal === '"use strict"') return true;
    }
  }
  return false;
}

function enclosingScope(
  node: ts.Node,
  scope: Scope,
  file: ts.SourceFile,
): Scope {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    if (node.name) {
      bind(
        scope,
        node.name,
        ts.isClassDeclaration(node) || !scope.variable ? lexical : local,
      );
    }
  } else if (ts.isEnumDeclaration(node)) {
    bind(scope, node.name);
  } else if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)) {
    bind(scope, node.name);
  }

  if (ts.isFunctionLike(node)) {
    const body = "body" in node ? node.body : undefined;
    const strict =
      scope.strict ||
      (body !== undefined &&
        ts.isBlock(body) &&
        hasStrictDirective(body.statements, file));
    scope = createScope(scope, true, strict);
    if (ts.isFunctionExpression(node) && node.name) bind(scope, node.name);
    for (const parameter of node.parameters) bind(scope, parameter.name);
  } else if (ts.isClassLike(node)) {
    scope = createScope(scope, false, true);
    if (node.name) bind(scope, node.name);
  } else if (ts.isModuleBlock(node) || ts.isClassStaticBlockDeclaration(node)) {
    scope = createScope(scope, true);
    // Namespace declarations can merge with other blocks or files.
    if (ts.isModuleBlock(node)) scope.dynamic = true;
  } else if (
    ts.isBlock(node) ||
    ts.isCaseBlock(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isCatchClause(node) ||
    ts.isWithStatement(node)
  ) {
    scope = createScope(scope, false);
    if (ts.isWithStatement(node)) scope.dynamic = true;
  }
  return scope;
}

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isPartiallyEmittedExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function member(
  node: ts.Expression,
): { base: ts.Expression; name: string | undefined } | undefined {
  if (ts.isPropertyAccessExpression(node))
    return { base: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node)) {
    const key = unwrap(node.argumentExpression);
    return {
      base: node.expression,
      name: ts.isStringLiteralLike(key) ? key.text : undefined,
    };
  }
  return undefined;
}

interface Site {
  readonly pattern: ConfigPattern;
  readonly kind: "server" | "browser" | "unsupported";
}

function callSite(target: ts.Expression, scope: Scope): Site | undefined {
  const expression = unwrap(target);
  if (ts.isIdentifier(expression)) {
    const binding = lookup(scope, expression.text);
    const pattern = binding?.pattern ?? configPattern(expression.text);
    if (!pattern) return undefined;
    const direct =
      expression === target &&
      binding?.kind === "import" &&
      !uncertainScope(scope);
    return { pattern, kind: direct ? "server" : "unsupported" };
  }

  const access = member(expression);
  if (!access) return undefined;
  const pattern = access.name && configPattern(access.name);
  if (pattern) return { pattern, kind: "unsupported" };
  if (access.name !== undefined && access.name !== "create") return undefined;
  const receiver = unwrap(access.base);
  const credentials = member(receiver);
  if (
    !credentials ||
    (credentials.name !== undefined && credentials.name !== "credentials")
  )
    return undefined;
  const owner = unwrap(credentials.base);
  const directOwner = ts.isIdentifier(owner) && owner.text === "navigator";
  const ownerAccess = member(owner);
  const ownerBase = ownerAccess && unwrap(ownerAccess.base);
  const explicitGlobal =
    ownerAccess?.name === "navigator" &&
    ownerBase &&
    ts.isIdentifier(ownerBase) &&
    (ownerBase.text === "window" ||
      ownerBase.text === "globalThis" ||
      ownerBase.text === "self");
  if (!directOwner && !explicitGlobal) return undefined;
  const direct =
    directOwner &&
    expression === target &&
    ts.isPropertyAccessExpression(expression) &&
    !ts.isOptionalChain(expression) &&
    receiver === access.base &&
    ts.isPropertyAccessExpression(receiver) &&
    !ts.isOptionalChain(receiver) &&
    owner === credentials.base &&
    !lookup(scope, "navigator") &&
    !uncertainScope(scope);
  return {
    pattern: "webauthn-offers",
    kind: direct ? "browser" : "unsupported",
  };
}

function forEachCallSite(
  target: ts.Expression,
  scope: Scope,
  charge: () => void,
  alias: boolean,
  report: (pattern: ConfigPattern, kind: Site["kind"]) => void,
): boolean {
  let seen = 0;
  function publish(pattern: ConfigPattern, kind: Site["kind"]): void {
    const bit = pattern === "webauthn-offers" ? 1 : 2;
    if ((seen & bit) !== 0) return;
    seen |= bit;
    report(pattern, kind);
  }
  function visit(node: ts.Expression, indirect: boolean): void {
    charge();
    const expr = unwrap(node);
    if (alias && (ts.isCallExpression(expr) || ts.isNewExpression(expr)))
      return;
    if (ts.isFunctionLike(expr) || ts.isClassLike(expr)) return;
    const site = callSite(node, scope);
    if (site) {
      publish(site.pattern, indirect ? "unsupported" : site.kind);
      return;
    }
    if (ts.isElementAccessExpression(expr)) {
      const base = unwrap(expr.expression);
      if (
        ts.isIdentifier(base) &&
        lookup(scope, base.text)?.kind === "namespace" &&
        !ts.isStringLiteralLike(unwrap(expr.argumentExpression))
      ) {
        publish("webauthn-offers", "unsupported");
        publish("verifier-allowlist", "unsupported");
        return;
      }
    }
    // A known API within an indirect callee is a gap, not a literal match.
    ts.forEachChild(expr, (child) => {
      if (ts.isExpression(child)) visit(child, true);
    });
  }
  visit(target, false);
  return seen !== 0;
}

function properties(
  expression: ts.Expression | undefined,
): Result<Map<string, ts.Expression | undefined>> {
  if (!expression || !ts.isObjectLiteralExpression(expression)) return dynamic;
  const values = new Map<string, ts.Expression | undefined>();
  for (const property of expression.properties) {
    const name = property.name;
    if (
      !name ||
      !(
        ts.isIdentifier(name) ||
        ts.isStringLiteral(name) ||
        ts.isNumericLiteral(name)
      )
    ) {
      return unsupported;
    }
    if (name.text === "__proto__" || values.has(name.text)) return unsupported;
    values.set(
      name.text,
      ts.isPropertyAssignment(property) ? property.initializer : undefined,
    );
  }
  return { value: values };
}

function integer(
  node: ts.Expression,
  file: ts.SourceFile,
  signed: boolean,
): number | undefined {
  const negative =
    signed &&
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken;
  const literal = negative ? node.operand : node;
  if (!ts.isNumericLiteral(literal)) return undefined;
  const start = literal.getStart(file);
  // A safe integer needs at most 53 binary digits, plus separators and the prefix.
  if (literal.end - start > 107) return undefined;
  const text = file.text.slice(start, literal.end);
  if (
    !/^(?:0|[1-9](?:_?[0-9])*|0[xX][a-fA-F0-9](?:_?[a-fA-F0-9])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*)$/u.test(
      text,
    )
  ) {
    return undefined;
  }
  const value = Number(literal.text) * (negative ? -1 : 1);
  return Number.isSafeInteger(value) ? value || 0 : undefined;
}

function algorithms(
  expression: ts.Expression | undefined,
  file: ts.SourceFile,
  browser: boolean,
): Result<readonly number[]> {
  if (!expression || !ts.isArrayLiteralExpression(expression)) return dynamic;
  if (expression.elements.length > maxAlgorithms) throw new SourceScanLimit();
  const found = new Set<number>();
  for (let element of expression.elements) {
    if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
      return unsupported;
    if (browser) {
      const entry = properties(element);
      if ("reason" in entry) return entry;
      const type = entry.value.get("type");
      if (!type || !ts.isStringLiteral(type) || type.text !== "public-key")
        return unsupported;
      const alg = entry.value.get("alg");
      if (!alg) return dynamic;
      element = alg;
    }
    const value = integer(element, file, true);
    if (value === undefined || value < -2147483648 || value > 2147483647)
      return dynamic;
    if (found.has(value)) return unsupported;
    found.add(value);
  }
  return { value: [...found] };
}

function configuration(
  call: ts.CallExpression,
  kind: "server" | "browser",
  file: ts.SourceFile,
): Result<readonly number[]> | undefined {
  const [argument] = call.arguments;
  if (
    call.arguments.length > 1 ||
    call.questionDotToken ||
    ts.isOptionalChain(call)
  )
    return unsupported;
  if (argument && ts.isSpreadElement(argument)) return unsupported;
  const options = properties(argument);
  if ("reason" in options) return options;
  if (kind === "server")
    return algorithms(options.value.get("supportedAlgorithmIDs"), file, false);
  if (!options.value.has("publicKey")) return undefined;
  const publicKey = properties(options.value.get("publicKey"));
  return "reason" in publicKey
    ? publicKey
    : algorithms(publicKey.value.get("pubKeyCredParams"), file, true);
}

interface GuardAccess {
  readonly name: string;
  readonly unit: "bytes" | "characters" | undefined;
}

function guardAccess(
  expression: ts.Expression,
  fields: ReadonlyMap<string, unknown>,
): GuardAccess | undefined {
  const node = unwrap(expression);
  const access = member(node);
  if (!access) return undefined;
  const root = unwrap(access.base);
  if (!ts.isIdentifier(root) || !fields.has(root.text)) return undefined;
  if (
    access.name !== "length" &&
    access.name !== "byteLength" &&
    access.name !== undefined
  )
    return undefined;
  const unit =
    node === expression &&
    ts.isPropertyAccessExpression(node) &&
    !ts.isOptionalChain(node) &&
    root === access.base
      ? access.name === "byteLength"
        ? "bytes"
        : "characters"
      : undefined;
  return { name: root.text, unit };
}

function immediateThrow(statement: ts.Statement): boolean {
  if (ts.isThrowStatement(statement)) return !!statement.expression;
  if (!ts.isBlock(statement)) return false;
  const first = statement.statements[0];
  return (
    first !== undefined && ts.isThrowStatement(first) && !!first.expression
  );
}

interface Guard {
  readonly node: ts.IfStatement;
  readonly scope: Scope;
  readonly access: GuardAccess;
  readonly constraint?: "maximum" | "fixed-width" | undefined;
  readonly literal?: ts.Expression | undefined;
}

function readGuards(
  node: ts.IfStatement,
  scope: Scope,
  fields: ReadonlyMap<string, unknown>,
  charge: () => void,
): readonly Guard[] {
  const condition = node.expression;
  if (ts.isBinaryExpression(condition)) {
    const left = guardAccess(condition.left, fields);
    const right = guardAccess(condition.right, fields);
    const op = condition.operatorToken.kind;
    if (immediateThrow(node.thenStatement)) {
      if (left && !right && op === ts.SyntaxKind.GreaterThanToken) {
        return [
          {
            node,
            scope,
            access: left,
            literal: condition.right,
            constraint: "maximum",
          },
        ];
      }
      if (
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
        !!left !== !!right
      ) {
        if (left)
          return [
            {
              node,
              scope,
              access: left,
              literal: condition.right,
              constraint: "fixed-width",
            },
          ];
        if (right)
          return [
            {
              node,
              scope,
              access: right,
              literal: condition.left,
              constraint: "fixed-width",
            },
          ];
      }
    }
  }
  const matched = new Map<string, Guard>();
  function visit(child: ts.Node): void {
    charge();
    if (ts.isFunctionLike(child) || ts.isClassLike(child)) return;
    if (
      ts.isPropertyAccessExpression(child) ||
      ts.isElementAccessExpression(child)
    ) {
      const access = guardAccess(child, fields);
      if (access && !matched.has(access.name))
        matched.set(access.name, { node, scope, access });
    }
    ts.forEachChild(child, visit);
  }
  visit(condition);
  return [...matched.values()];
}

function parse(input: SourceScanInput): ParsedSource {
  const js = input.language === "javascript";
  try {
    return compiler.createSourceFile(
      js
        ? input.jsx
          ? "source.jsx"
          : "source.js"
        : input.jsx
          ? "source.tsx"
          : "source.ts",
      input.text,
      input.strictModule
        ? {
            languageVersion: ts.ScriptTarget.Latest,
            setExternalModuleIndicator: compiler.getSetExternalModuleIndicator({
              moduleDetection: ts.ModuleDetectionKind.Force,
            }),
          }
        : ts.ScriptTarget.Latest,
      false,
      js
        ? input.jsx
          ? ts.ScriptKind.JSX
          : ts.ScriptKind.JS
        : input.jsx
          ? ts.ScriptKind.TSX
          : ts.ScriptKind.TS,
    );
  } catch (error) {
    // The compiler parser is recursive, even when parent links are off.
    if (error instanceof RangeError) throw new SourceScanLimit();
    throw error;
  }
}

// Build all scopes before resolving uses so later declarations shadow earlier reads.
function visitSource(
  input: SourceScanInput,
  collect: (node: ts.Node, scope: Scope) => void,
) {
  const file = parse(input);
  const span = sourceSpans(input.text);
  const nodeSpan = (node: ts.Node) => span(node.getStart(file), node.end);
  function invalidSource(error: SourceGap["span"]) {
    return { error };
  }
  function diagnosticSpan(diagnostic: ts.Diagnostic) {
    const { start, length } = diagnostic;
    const safeSpan =
      start !== undefined &&
      length !== undefined &&
      start >= 0 &&
      length >= 0 &&
      start + length <= input.text.length
        ? span(start, start + length)
        : null;
    return safeSpan;
  }
  const syntax = file.parseDiagnostics[0];

  const varLists: { node: ts.VariableDeclarationList; scope: Scope }[] = [];
  const legacyHoists: { name: ts.Identifier; enclosing: Scope }[] = [];
  const root = createScope(
    undefined,
    true,
    ts.isExternalModule(file) || hasStrictDirective(file.statements, file),
  );
  let count = 0;
  let malformed: ts.Node | undefined;
  function charge(): void {
    if (++count > maxNodes) throw new SourceScanLimit();
  }
  function visit(
    node: ts.Node,
    outer: Scope,
    depth: number,
    parent?: ts.Node,
    grandparent?: ts.Node,
  ): void {
    charge();
    if (depth > maxDepth) throw new SourceScanLimit();
    const importing =
      ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node);
    if (!syntax && importing && !validImportContext(node, parent, grandparent))
      malformed ??= node;
    if (
      parent &&
      ts.isObjectLiteralExpression(parent) &&
      (("questionToken" in node && node.questionToken !== undefined) ||
        ("exclamationToken" in node && node.exclamationToken !== undefined) ||
        ((ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node)) &&
          "modifiers" in node &&
          node.modifiers !== undefined))
    ) {
      malformed ??= node;
    }
    // Recovery nodes count too. A diagnostic cannot exempt the rest of
    // a file from the node and depth limits.
    if (syntax || malformed) {
      ts.forEachChild(node, (child) =>
        visit(child, outer, depth + 1, node, parent),
      );
      return;
    }
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      !outer.strict &&
      !outer.variable &&
      outer.parent
    )
      legacyHoists.push({ name: node.name, enclosing: outer.parent });
    // Body variables are not visible to parameter initializers.
    const scope =
      ts.isBlock(node) && parent && ts.isFunctionLike(parent)
        ? createScope(outer, true)
        : enclosingScope(node, outer, file);
    if (importing) {
      if (ts.isImportDeclaration(node)) bindImport(scope, node);
      else {
        const reference = node.moduleReference;
        const specifier = ts.isExternalModuleReference(reference)
          ? reference.expression
          : undefined;
        const known =
          specifier &&
          ts.isStringLiteral(specifier) &&
          specifier.text === serverPackage;
        bind(scope, node.name, known ? { kind: "namespace" } : local);
      }
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      const { name } = node.variableDeclaration;
      bind(scope, name, ts.isIdentifier(name) ? local : lexical);
    } else if (ts.isVariableDeclarationList(node)) {
      const blockScoped = (node.flags & ts.NodeFlags.BlockScoped) !== 0;
      const owner = blockScoped ? scope : variableScope(scope);
      if (!blockScoped) varLists.push({ node, scope });
      for (const declaration of node.declarations)
        bind(owner, declaration.name, blockScoped ? lexical : local);
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (!scope.strict && ts.isIdentifier(callee) && callee.text === "eval") {
        variableScope(scope).dynamic = true;
      }
    }
    collect(node, scope);
    // Method keys and decorators cannot see the method's parameters.
    const keyScope = ts.isFunctionLike(node) ? outer : undefined;
    const decoratorScope =
      keyScope ??
      (ts.isParameter(node) && parent && ts.isFunctionLike(parent)
        ? outer.parent
        : undefined);
    ts.forEachChild(node, (child) => {
      const enclosing = ts.isComputedPropertyName(child)
        ? keyScope
        : ts.isDecorator(child)
          ? decoratorScope
          : undefined;
      visit(child, enclosing ?? scope, depth + 1, node, parent);
    });
  }
  visit(file, root, 0);
  if (syntax) return invalidSource(diagnosticSpan(syntax));
  if (malformed) return invalidSource(nodeSpan(malformed));
  // Annex B adds a legacy var binding only if it does not cross a lexical declaration.
  for (const { name, enclosing } of legacyHoists) {
    if (varConflict(enclosing, name)) continue;
    const owner = variableScope(enclosing);
    if (!owner.names.has(name.text)) bind(owner, name);
  }
  // Check each var's hoisting path after all bindings are known.
  for (const { node, scope } of varLists) {
    for (const { name } of node.declarations) {
      const conflict = varConflict(scope, name);
      if (conflict) return invalidSource(nodeSpan(conflict));
    }
  }
  try {
    // The pinned compiler defaults to strict mode even for scripts.
    compiler.bindSourceFile(file, {
      target: ts.ScriptTarget.Latest,
      alwaysStrict: false,
    });
  } catch (error) {
    if (error instanceof RangeError) throw new SourceScanLimit();
    throw error;
  }
  const bindError = file.bindDiagnostics.find(
    ({ category }) => category === ts.DiagnosticCategory.Error,
  );
  if (bindError) return invalidSource(diagnosticSpan(bindError));

  return { file, nodeSpan, charge };
}

// The parser accepts await in synchronous functions. TypeScript normally
// diagnoses this later, during a semantic check that would require a Program.
function legalAwait(node: ts.Node): boolean {
  for (let owner = node.parent; ; owner = owner.parent) {
    if (ts.isSourceFile(owner)) return ts.isExternalModule(owner);
    if (
      ts.isParameter(owner) ||
      ts.isClassStaticBlockDeclaration(owner) ||
      ts.isPropertyDeclaration(owner)
    )
      return false;
    if (ts.isFunctionLike(owner))
      return (
        ts.canHaveModifiers(owner) &&
        !!ts
          .getModifiers(owner)
          ?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
      );
  }
}

/** Inspect authentication syntax in the selected file without resolving imports. */
export function inspectDoctorTypescript(
  input: SourceScanInput,
): readonly DoctorObservation[] {
  const identifiers = new Map<ts.Identifier, Scope>();
  const awaits: ts.Node[] = [];
  const source = visitSource(input, (node, scope) => {
    if (ts.isIdentifier(node)) identifiers.set(node, scope);
    if (
      ts.isAwaitExpression(node) ||
      (ts.isForOfStatement(node) && node.awaitModifier)
    )
      awaits.push(node);
  });
  if ("error" in source) return invalidAuthentication(source.error);
  const illegal = awaits.find((node) => !legalAwait(node));
  if (illegal) return invalidAuthentication(source.nodeSpan(illegal));

  const references = new Map<ts.Identifier, ts.Identifier[]>();
  let browser = false;
  for (const [id, scope] of identifiers) {
    const binding = lookup(scope, id.text);
    if (!binding && id.text === "navigator" && !uncertainScope(scope)) {
      const credentials = id.parent;
      const method = credentials.parent;
      if (
        ts.isPropertyAccessExpression(credentials) &&
        credentials.expression === id &&
        credentials.name.text === "credentials" &&
        ts.isPropertyAccessExpression(method) &&
        (method.name.text === "get" || method.name.text === "create") &&
        ts.isCallExpression(method.parent) &&
        method.parent.expression === method
      )
        browser = true;
    }
    const declaration = binding?.declaration;
    if (!declaration || declaration === id || uncertainScope(scope)) continue;
    const uses = references.get(declaration);
    if (uses) uses.push(id);
    else references.set(declaration, [id]);
  }
  return inspectAuthentication(
    source.file,
    references,
    source.nodeSpan,
    maxResults,
    browser,
  );
}

/** Inspect registration options and field limits for audit. */
export function inspectTypescript(input: SourceScanInput): SourceScan {
  const patterns = new Set(input.patterns);
  patterns.delete("postgres-column");
  const gaps: SourceGap[] = [];
  const observations: SourceObservation[] = [];
  if (patterns.size === 0) return { observations, gaps };

  const fields = new Map<string, IdentifierField | null>();
  if (patterns.has("length-guard")) {
    for (const field of input.fields) {
      if (field.kind === "identifier")
        fields.set(field.name, fields.has(field.name) ? null : field);
    }
  }
  const scanConfiguration =
    patterns.has("webauthn-offers") || patterns.has("verifier-allowlist");
  const candidates: (
    | {
        readonly kind: "call";
        readonly node: ts.CallExpression;
        readonly scope: Scope;
      }
    | {
        readonly kind: "guard";
        readonly node: ts.IfStatement;
        readonly scope: Scope;
      }
    | {
        readonly kind: "alias";
        readonly node: ts.Expression;
        readonly scope: Scope;
      }
  )[] = [];
  const source = visitSource(input, (node, scope) => {
    if (ts.isCallExpression(node)) {
      if (scanConfiguration) candidates.push({ kind: "call", node, scope });
    } else if (fields.size > 0 && ts.isIfStatement(node)) {
      candidates.push({ kind: "guard", node, scope });
    }
    if (scanConfiguration) {
      const expression =
        ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)
          ? node.initializer
          : ts.isBinaryExpression(node) &&
              node.operatorToken.kind === ts.SyntaxKind.EqualsToken
            ? node.right
            : ts.isReturnStatement(node)
              ? node.expression
              : undefined;
      if (expression)
        candidates.push({ kind: "alias", node: expression, scope });
    }
  });
  if ("error" in source) {
    for (const pattern of patterns)
      gaps.push({ pattern, reason: "parse-error", span: source.error });
    return { observations, gaps };
  }
  const { file, nodeSpan, charge } = source;
  function reserve(): void {
    if (gaps.length + observations.length >= maxResults)
      throw new SourceScanLimit();
  }
  function gap(
    pattern: SourceGap["pattern"],
    reason: SourceGap["reason"],
    node: ts.Node,
  ): void {
    reserve();
    gaps.push({ pattern, reason, span: nodeSpan(node) });
  }
  function unsupportedPackage(node: ts.Node): void {
    if (patterns.has("webauthn-offers"))
      gap("webauthn-offers", "unsupported-syntax", node);
    if (patterns.has("verifier-allowlist"))
      gap("verifier-allowlist", "unsupported-syntax", node);
  }
  const guards: Guard[] = [];
  const guardBindings = new Map<
    string,
    { binding: Binding | undefined; ambiguous: boolean }
  >();
  for (const { node, scope, kind } of candidates) {
    if (kind === "guard") {
      for (const guard of readGuards(node, scope, fields, charge)) {
        if (guards.length >= maxResults) throw new SourceScanLimit();
        const { name } = guard.access;
        const binding = lookup(scope, name);
        const prior = guardBindings.get(name);
        if (prior) prior.ambiguous ||= prior.binding !== binding;
        else
          guardBindings.set(name, {
            binding,
            ambiguous: binding?.kind === "ambiguous",
          });
        guards.push(guard);
      }
    } else if (kind === "alias") {
      const classified = forEachCallSite(
        node,
        scope,
        charge,
        true,
        (pattern) => {
          if (patterns.has(pattern)) gap(pattern, "unsupported-syntax", node);
        },
      );
      if (
        !classified &&
        ts.isIdentifier(node) &&
        lookup(scope, node.text)?.kind === "namespace"
      )
        unsupportedPackage(node);
    } else {
      const classified = forEachCallSite(
        node.expression,
        scope,
        charge,
        false,
        (pattern, target) => {
          if (!patterns.has(pattern)) return;
          const result =
            target === "unsupported"
              ? unsupported
              : configuration(node, target, file);
          if (!result) return;
          if ("reason" in result) gap(pattern, result.reason, node);
          else {
            reserve();
            observations.push({
              kind: "configuration",
              pattern,
              key:
                pattern === "webauthn-offers"
                  ? "registration-offers"
                  : "registration-allowlist",
              value: result.value,
              span: nodeSpan(node),
            });
          }
        },
      );
      if (!classified) {
        const [specifier] = node.arguments;
        if (
          specifier &&
          ts.isStringLiteral(specifier) &&
          specifier.text === serverPackage &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) &&
              node.expression.text === "require"))
        ) {
          unsupportedPackage(node);
        }
      }
    }
  }

  for (const { node, scope, access, literal, constraint } of guards) {
    const field = fields.get(access.name);
    if (
      !field ||
      guardBindings.get(access.name)?.ambiguous ||
      uncertainScope(scope)
    ) {
      gap("length-guard", "unbound-field", node);
    } else if (!literal || !constraint || !access.unit) {
      gap("length-guard", "unsupported-syntax", node);
    } else if (
      access.unit !== field.unit ||
      (access.unit === "characters" && field.encoding !== "base64url")
    ) {
      gap("length-guard", "unbound-field", node);
    } else {
      const limit = integer(literal, file, false);
      if (limit === undefined) gap("length-guard", "dynamic-value", node);
      else {
        reserve();
        observations.push({
          kind: "schema-limit",
          pattern: "length-guard",
          field: field.field,
          limit,
          unit: access.unit,
          constraint,
          span: nodeSpan(node),
        });
      }
    }
  }
  return { observations, gaps };
}
