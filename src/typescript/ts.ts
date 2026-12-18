/**
 * The TypeScript 7 API, in the shape the rest of jsii-rosetta uses: one module with the AST types and enums, the
 * `isXxx` type guards and the compiler API types (`Program`, `TypeChecker`, `Symbol`, `Type`).
 *
 * The TypeScript package is an ES module, so it is loaded with Node's own `require` instead of a static import. Jest's
 * module loader cannot load ES modules through `require()`, while Node 22.13 and later can.
 *
 * The package is installed under the `@typescript/native` alias and imported as `#typescript`
 * (see the `imports` field of package.json).
 */
import * as nodeModule from 'node:module';

import type * as astTypes from '#typescript/ast';
import type * as syncTypes from '#typescript/sync';

export type * from '#typescript/ast';
export type { Diagnostic, Program, Symbol, Type } from '#typescript/sync';
export type TypeChecker = syncTypes.Checker;
export type SyntaxKind = astTypes.SyntaxKind;
export type DiagnosticCategory = syncTypes.DiagnosticCategory;
export type ModifierFlags = astTypes.ModifierFlags;
export type MethodSignature = astTypes.MethodSignatureDeclaration;
export type PropertySignature = astTypes.PropertySignatureDeclaration;

const nativeRequire = nodeCreateRequire(__filename);
const astModule: typeof astTypes = nativeRequire('#typescript/ast');
const syncModule: typeof syncTypes = nativeRequire('#typescript/sync');

export const { SyntaxKind, ModifierFlags, ScriptKind, ScriptTarget } = astModule;
export const { TypeFlags, SymbolFlags, ObjectFlags, DiagnosticCategory, ModuleKind, ModuleResolutionKind } = syncModule;
export const { getNameOfDeclaration } = astModule;

export function getCombinedModifierFlags(node: astTypes.Node): astTypes.ModifierFlags {
  return astModule.getCombinedModifierFlags(node as astTypes.Declaration);
}

// These guards are called by the names they had in TypeScript 6.
export const isAccessor = astModule.isAccessorDeclaration;
export const isMethodSignature = astModule.isMethodSignatureDeclaration;
export const isParameter = astModule.isParameterDeclaration;
export const isPropertySignature = astModule.isPropertySignatureDeclaration;
export const isStringLiteralLike = astModule.isStringLiteralLikeNode;
export const isTypeAssertionExpression = astModule.isTypeAssertion;

export const {
  isArrayLiteralExpression,
  isAsExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isCallLikeExpression,
  isClassDeclaration,
  isComputedPropertyName,
  isConstructorDeclaration,
  isEnumDeclaration,
  isEnumMember,
  isExpressionStatement,
  isFunctionLike,
  isIdentifier,
  isImportDeclaration,
  isImportSpecifier,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isModuleDeclaration,
  isNamespaceExport,
  isNamespaceExportDeclaration,
  isNamespaceImport,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSourceFile,
  isStringLiteral,
  isToken,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVoidExpression,
} = astModule;

export const { formatDiagnosticsWithColorAndContext } = syncModule;
export const { versionMajorMinor }: { versionMajorMinor: `${number}.${number}` } = nativeRequire('#typescript');

/** The one TypeScript process of this Node.js process, started on first use. */
let sharedApi: syncTypes.API | undefined;

function api(): syncTypes.API {
  sharedApi ??= new syncModule.API({ cwd: process.cwd() });
  return sharedApi;
}

/**
 * Parse source text that is not part of a program.
 */
export function createSourceFile(fileName: string, sourceText: string): astTypes.SourceFile {
  return api().createSourceFile(fileName, sourceText).sourceFile;
}

/**
 * Create a program for files that only exist in memory. Files that are not in `files` are read from disk.
 */
export function createInMemoryProgram(
  rootFiles: string[],
  files: Record<string, string>,
  compilerOptions: Record<string, unknown>,
): { program: syncTypes.Program; checker: syncTypes.Checker } {
  const snapshot = api().createSnapshot({
    createPrograms: [{ rootFiles, compilerOptions }],
    fileSystem: { kind: 'layer', files },
  });
  const [project] = snapshot.getProjects();
  return { program: project.program, checker: project.checker };
}

/**
 * The declarations of a symbol. The TypeScript 7 API hands out handles for them, which are read from the TypeScript
 * process when resolved.
 */
export function declarationsOf(symbol: syncTypes.Symbol): astTypes.Node[] {
  return symbol.declarations.flatMap((handle) => (handle.resolve() ?? []) as astTypes.Node);
}

/**
 * The declaration that gives a symbol its value, if it has one.
 */
export function valueDeclarationOf(symbol: syncTypes.Symbol): astTypes.Node | undefined {
  return symbol.valueDeclaration?.resolve() as astTypes.Node | undefined;
}

/**
 * Whether a property or method is marked optional with a `?`. TypeScript 7 keeps `?` and `!` on the same field.
 */
export function hasQuestionToken(node: { readonly postfixToken?: astTypes.Node }): boolean {
  return node.postfixToken?.kind === SyntaxKind.QuestionToken;
}

/**
 * The name a class `extends` clause or an `implements` clause refers to. TypeScript 7 parses the first as an
 * expression with type arguments and the second as a type reference.
 */
export function heritageTypeName(type: astTypes.HeritageClauseElement): astTypes.Node {
  return type.kind === SyntaxKind.ExpressionWithTypeArguments ? type.expression : type.typeName;
}

/**
 * A view of a qualified name (`a.B`) as the property access TypeScript 6 parsed it as. Every other property reads
 * through to the qualified name.
 */
export function qualifiedNameAsPropertyAccess(name: astTypes.QualifiedName): astTypes.PropertyAccessExpression {
  const overrides: Record<string | symbol, unknown> = {
    kind: SyntaxKind.PropertyAccessExpression,
    expression: name.left,
    name: name.right,
  };
  return new Proxy(name, {
    get: (target, key) => (key in overrides ? overrides[key] : Reflect.get(target, key, target)),
  }) as unknown as astTypes.PropertyAccessExpression;
}

/**
 * A diagnostic for a span of a source file, with what the diagnostic formatter needs to print the code around it.
 * Like TypeScript, it shows the first two and the last two lines of a span of more than five lines.
 */
export function sourceDiagnostic(
  sourceFile: astTypes.SourceFile,
  pos: number,
  end: number,
  diagnostic: Pick<syncTypes.Diagnostic, 'category' | 'code' | 'source' | 'text'>,
): syncTypes.Diagnostic {
  const startPosition = sourceFile.getLineAndCharacterOfPosition(pos);
  const endPosition = sourceFile.getLineAndCharacterOfPosition(end);
  const lines = sourceFile.text.split(/\r?\n/);
  const lastLine = endPosition.line;
  const shownLines = new Set<number>();
  for (let line = startPosition.line; line <= lastLine; line++) {
    const skipped = lastLine - startPosition.line >= 4 && line > startPosition.line + 1 && line < lastLine - 1;
    if (!skipped) {
      shownLines.add(line);
    }
  }
  return {
    ...diagnostic,
    fileName: sourceFile.fileName as syncTypes.Diagnostic['fileName'],
    pos,
    end,
    startPosition,
    endPosition,
    sourceLines: [...shownLines].map((line) => ({ line, text: lines[line] ?? '' })),
  };
}

/**
 * Sort diagnostics by file, position and code, and drop exact duplicates.
 */
export function sortAndDeduplicateDiagnostics(diagnostics: readonly syncTypes.Diagnostic[]): syncTypes.Diagnostic[] {
  const compare = (a: syncTypes.Diagnostic, b: syncTypes.Diagnostic) =>
    (a.fileName ?? '').localeCompare(b.fileName ?? '') ||
    a.pos - b.pos ||
    a.end - b.end ||
    a.code - b.code ||
    a.text.localeCompare(b.text);
  const sorted = [...diagnostics].sort(compare);
  return sorted.filter((diagnostic, i) => i === 0 || compare(sorted[i - 1], diagnostic) !== 0);
}

export const TYPESCRIPT_VERSION: string = nativeRequire('#typescript/package.json').version;

/**
 * `createRequire` from Node's own `Module`, even when a test runner (jest) hands out a sandboxed subclass whose
 * loader cannot load ES modules: the real class is the deepest one on the prototype chain that has `createRequire`.
 */
function nodeCreateRequire(filename: string): NodeJS.Require {
  let real: any = (nodeModule as any).Module ?? nodeModule;
  while (typeof Object.getPrototypeOf(real)?.createRequire === 'function') {
    real = Object.getPrototypeOf(real);
  }
  return real.createRequire(filename);
}
