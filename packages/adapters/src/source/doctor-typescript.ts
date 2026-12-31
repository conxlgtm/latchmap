import type { AuditSourceSpan } from "@latchmap/core/audit-input";
import type { DoctorObservation } from "@latchmap/core/doctor-input";
import ts from "typescript";
import { SourceScanLimit } from "./scan.ts";

const fields = ["credential-use", "uv-use"] as const;
const checks = ["server-passkey", "auth-hook", ...fields] as const;
type Check = (typeof checks)[number];
type References = ReadonlyMap<ts.Identifier, readonly ts.Identifier[]>;
type Emit = (
  id: Check,
  state: DoctorObservation["state"],
  reason: string,
  node: ts.Node | null,
) => void;

/** A parser or binder diagnostic invalidates all four syntax checks in this file. */
export function invalidAuthentication(
  span: AuditSourceSpan | null,
): DoctorObservation[] {
  // An insertion point (often EOF) has no source characters to cite.
  const location =
    span &&
    span.startLine === span.endLine &&
    span.startColumn === span.endColumn
      ? null
      : span;
  return checks.map((id) => ({
    id,
    state: "unknown",
    reason: "parse-error",
    span: location,
  }));
}

// A missing member and an unreadable member answer different questions.
function property(
  object: ts.Node | null | undefined,
  key: string,
): ts.Node | null | undefined {
  if (object === undefined) return undefined;
  if (!object || !ts.isObjectLiteralExpression(object)) return null;
  let found: ts.Node | undefined;
  for (const item of object.properties) {
    const name = item.name;
    if (!name || ts.isComputedPropertyName(name) || name.text === "__proto__")
      return null;
    if (name.text !== key) continue;
    if (found) return null;
    found = ts.isPropertyAssignment(item) ? item.initializer : item;
  }
  return found;
}

function option(call: ts.CallExpression, name: string) {
  return call.arguments.length > 1 ? null : property(call.arguments[0], name);
}

function topLevel(call: ts.CallExpression): boolean {
  const parent = call.parent;
  if (ts.isExportAssignment(parent) || ts.isExpressionStatement(parent))
    return ts.isSourceFile(parent.parent);
  if (!ts.isVariableDeclaration(parent) || parent.initializer !== call)
    return false;
  const list = parent.parent;
  return (
    ts.isVariableDeclarationList(list) &&
    !!(list.flags & ts.NodeFlags.Const) &&
    ts.isVariableStatement(list.parent) &&
    ts.isSourceFile(list.parent.parent)
  );
}

// Exclude property names and erased types, even when they spell a bound name.
function valueUse(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (
    (ts.isBindingElement(parent) && parent.propertyName === id) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ("name" in parent &&
      parent.name === id &&
      !ts.isShorthandPropertyAssignment(parent))
  )
    return false;
  for (let node: ts.Node = parent; !ts.isSourceFile(node); node = node.parent) {
    if (ts.isTypeNode(node)) return false;
  }
  return true;
}

// Include destructuring targets as well as ordinary assignments. Even a later
// assignment makes the origin ambiguous without a control-flow analysis.
function written(node: ts.Node): boolean {
  for (;;) {
    const parent = node.parent;
    if (ts.isBinaryExpression(parent))
      return (
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      );
    if (ts.isForInStatement(parent) || ts.isForOfStatement(parent))
      return parent.initializer === node;
    if (
      ts.isPostfixUnaryExpression(parent) ||
      ts.isPrefixUnaryExpression(parent)
    )
      return (
        parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken
      );
    if (ts.isDeleteExpression(parent)) return true;
    if (!(
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isArrayLiteralExpression(parent)
    ))
      return false;
    node = parent;
  }
}

// Only follow direct dot accesses from the same declaration. Ignore unrelated
// properties and leave an unresolved alias or computed access for manual review.
function readFields(
  uses: readonly ts.Identifier[],
  site: ts.Node,
  context: boolean,
  emit: Emit,
) {
  const reads = new Map<Check, ts.Node>();
  const writes = new Map<Check, ts.Node>();
  let indirect: ts.Node | undefined;
  const path = context
    ? ["verification", "authenticationInfo"]
    : ["authenticationInfo"];

  function follow(node: ts.Node, depth = 0, direct = true): void {
    if (written(node)) {
      for (const field of fields) writes.set(field, node);
      return;
    }
    const member = node.parent;
    // Follow brackets and wrappers only to find writes. They never qualify
    // an indirect expression as a direct read of the verifier result.
    if (
      ts.isParenthesizedExpression(member) ||
      ts.isAsExpression(member) ||
      ts.isNonNullExpression(member) ||
      ts.isSatisfiesExpression(member) ||
      ts.isTypeAssertionExpression(member)
    ) {
      indirect ??= node;
      return follow(member, depth, false);
    }
    if (
      !(
        ts.isPropertyAccessExpression(member) ||
        ts.isElementAccessExpression(member)
      ) ||
      member.expression !== node
    ) {
      indirect ??= node;
      return;
    }
    const dot = ts.isPropertyAccessExpression(member);
    const supported = direct && dot && !ts.isOptionalChain(member);
    if (!supported) indirect ??= node;
    const key = dot
      ? member.name.text
      : ts.isStringLiteralLike(member.argumentExpression)
        ? member.argumentExpression.text
        : undefined;
    if (depth < path.length) {
      if (key === undefined || key === path[depth])
        follow(member, depth + 1, supported);
      return;
    }
    if (key === undefined && written(member)) {
      for (const field of fields) writes.set(field, member);
      return;
    }
    if (key !== "credentialID" && key !== "userVerified") return;
    const field = key === "credentialID" ? "credential-use" : "uv-use";
    if (written(member)) writes.set(field, member);
    else if (supported && !reads.has(field)) reads.set(field, member);
  }
  for (const id of uses) {
    if (valueUse(id)) follow(id);
  }
  for (const field of fields) {
    const writtenAt = writes.get(field);
    const read = reads.get(field);
    const reason =
      field === "credential-use" ? "credential-reference" : "uv-reference";
    if (writtenAt) emit(field, "unknown", "modified-result", writtenAt);
    else if (read) emit(field, "present", reason, read);
    else if (indirect) emit(field, "unknown", "indirect-reference", indirect);
    else emit(field, "not-seen", "no-" + reason, site);
  }
}

function verificationParameter(
  pattern: ts.ObjectBindingPattern,
): ts.Identifier | null | undefined {
  let found: ts.Identifier | undefined;
  let rest = false;
  for (const item of pattern.elements) {
    if (item.dotDotDotToken) {
      rest = true;
      continue;
    }
    const key = item.propertyName ?? item.name;
    if (ts.isComputedPropertyName(key)) return null;
    if (
      !(ts.isIdentifier(key) || ts.isStringLiteral(key)) ||
      key.text !== "verification"
    )
      continue;
    if (found || item.initializer || !ts.isIdentifier(item.name)) return null;
    found = item.name;
  }
  // A remaining object could contain verification if no explicit binding took it.
  return found ?? (rest ? null : undefined);
}

function inlineFunction(
  node: ts.Node | undefined | null,
): node is ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression {
  return (
    !!node &&
    (ts.isMethodDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node)) &&
    !!node.body &&
    !node.asteriskToken
  );
}

function inspectPlugin(call: ts.CallExpression, refs: References, emit: Emit) {
  emit("server-passkey", "present", "better-auth-plugin", call);
  const hook = property(option(call, "authentication"), "afterVerification");
  if (hook === undefined) {
    const registration = property(
      option(call, "registration"),
      "afterVerification",
    );
    const reason = inlineFunction(registration)
      ? "registration-hook-only"
      : "no-authentication-hook";
    emit("auth-hook", "not-seen", reason, call);
    for (const field of fields) emit(field, "not-checked", reason, call);
    return;
  }
  if (!inlineFunction(hook)) {
    for (const key of ["auth-hook", ...fields] as const)
      emit(key, "unknown", "dynamic-hook", hook ?? call);
    return;
  }
  emit("auth-hook", "present", "authentication-hook", hook);
  const [param] = hook.parameters;
  if (!param) return readFields([], hook, false, emit);
  if (
    hook.parameters.length === 1 &&
    !param.initializer &&
    !param.dotDotDotToken
  ) {
    if (ts.isIdentifier(param.name))
      return readFields(refs.get(param.name) ?? [], hook, true, emit);
    if (ts.isObjectBindingPattern(param.name)) {
      const binding = verificationParameter(param.name);
      if (binding === undefined) return readFields([], hook, false, emit);
      if (binding)
        return readFields(refs.get(binding) ?? [], hook, false, emit);
    }
  }
  for (const field of fields)
    emit(field, "unknown", "unsupported-parameter", param);
}

function inspectVerifier(
  call: ts.CallExpression,
  refs: References,
  emit: Emit,
) {
  emit("server-passkey", "present", "simplewebauthn-call", call);
  emit("auth-hook", "not-checked", "direct-verifier", null);
  const awaited = call.parent;
  const binding = awaited.parent;
  if (
    ts.isAwaitExpression(awaited) &&
    ts.isVariableDeclaration(binding) &&
    binding.initializer === awaited &&
    ts.isIdentifier(binding.name) &&
    ts.isVariableDeclarationList(binding.parent) &&
    binding.parent.flags & ts.NodeFlags.Const
  ) {
    return readFields(refs.get(binding.name) ?? [], binding, false, emit);
  }
  for (const field of fields) emit(field, "unknown", "unresolved-result", call);
}

/** Inspect each selected call independently. Only check IDs, reasons and spans leave the parser. */
export function inspectAuthentication(
  file: ts.SourceFile,
  refs: References,
  span: (node: ts.Node) => AuditSourceSpan,
  limit: number,
  browser: boolean,
): readonly DoctorObservation[] {
  const results: DoctorObservation[] = [];
  const emit: Emit = (id, state, reason, node) => {
    if (results.length >= limit) throw new SourceScanLimit();
    results.push({ id, state, reason, span: node ? span(node) : null });
  };
  function unresolved(node: ts.Node) {
    for (const key of checks)
      emit(key, "unknown", "dynamic-configuration", node);
  }
  const configs = new Set<ts.CallExpression>();
  const plugins = new Set<ts.CallExpression>();
  let fallback: string | undefined = browser ? "client-only" : undefined;
  for (const stmt of file.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier)
    )
      continue;
    const source = stmt.moduleSpecifier.text;
    const clause = stmt.importClause;
    if (
      clause?.isTypeOnly ||
      !clause?.namedBindings ||
      !ts.isNamedImports(clause.namedBindings)
    )
      continue;
    for (const spec of clause.namedBindings.elements) {
      if (spec.isTypeOnly) continue;
      const name = (spec.propertyName ?? spec.name).text;
      const config = source === "better-auth" && name === "betterAuth";
      const plugin = source === "@better-auth/passkey" && name === "passkey";
      const simple = source === "@simplewebauthn/server";
      if (
        source === "@better-auth/passkey/client" ||
        source === "@simplewebauthn/browser"
      )
        fallback = "client-only";
      if (
        simple &&
        (name === "generateRegistrationOptions" ||
          name === "verifyRegistrationResponse")
      )
        fallback = "registration-only";
      if (!(
        config ||
        plugin ||
        (simple && name === "verifyAuthenticationResponse")
      ))
        continue;
      fallback ??= "import-only";
      for (const use of refs.get(spec.name) ?? []) {
        if (!valueUse(use)) continue;
        const call = use.parent;
        if (
          stmt.attributes ||
          !ts.isCallExpression(call) ||
          call.expression !== use ||
          ts.isOptionalChain(call)
        )
          unresolved(use);
        else if (config) configs.add(call);
        else if (plugin) plugins.add(call);
        else inspectVerifier(call, refs, emit);
      }
    }
  }
  for (const config of configs) {
    const list = option(config, "plugins");
    // Keep an explicit server with no plugin in the selection. Otherwise
    // an unrelated, configured app could satisfy every gate on its behalf.
    if (
      topLevel(config) &&
      config.arguments.length === 1 &&
      (list === undefined ||
        (list && ts.isArrayLiteralExpression(list) && !list.elements.length))
    ) {
      emit("server-passkey", "not-seen", "no-server-plugin", config);
      for (const key of ["auth-hook", ...fields] as const)
        emit(key, "not-checked", "no-server-plugin", config);
      continue;
    }
    if (
      !topLevel(config) ||
      !list ||
      !ts.isArrayLiteralExpression(list) ||
      list.elements.some(ts.isSpreadElement)
    ) {
      unresolved(config);
      continue;
    }
    let found = false;
    for (const item of list.elements) {
      if (ts.isCallExpression(item) && plugins.delete(item)) {
        found = true;
        inspectPlugin(item, refs, emit);
      }
    }
    if (!found) unresolved(config);
  }
  for (const plugin of plugins) unresolved(plugin);
  if (!results.length && fallback) {
    for (const key of checks) emit(key, "not-checked", fallback, null);
  }
  return results;
}
