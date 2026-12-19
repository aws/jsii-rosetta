/**
 * The TypeScript 7 API in one place: the AST (`#typescript/ast`), the types and enums of the checker
 * (`#typescript/sync`), and the few helpers rosetta needs on top of them.
 *
 * `#typescript` is the `@typescript/native` package, see the `imports` field of package.json.
 */
import * as ast from '#typescript/ast';
import { API } from '#typescript/sync';
import type { Checker, Diagnostic, Program, Symbol } from '#typescript/sync';

export * from '#typescript/ast';
export {
  DiagnosticCategory,
  ModuleKind,
  ModuleResolutionKind,
  ObjectFlags,
  SymbolFlags,
  TypeFlags,
  formatDiagnosticsWithColorAndContext,
} from '#typescript/sync';
export type { Checker, Diagnostic, Program, Symbol, Type } from '#typescript/sync';

/** The one TypeScript process of this thread, started on first use. */
let sharedApi: API | undefined;

function api(): API {
  sharedApi ??= new API({ cwd: process.cwd() });
  return sharedApi;
}

/**
 * Stop the TypeScript process of this thread. The next use starts a new one.
 *
 * The process starts in the current directory, which is the compilation directory during a translation. Windows can't
 * delete a directory that a running process has as its current directory, so the process must be stopped first.
 */
export function closeTypeScript(): void {
  sharedApi?.close();
  sharedApi = undefined;
}

/**
 * Parse source text that is not part of a program.
 */
export function createSourceFile(fileName: string, sourceText: string): ast.SourceFile {
  return api().createSourceFile(fileName, sourceText).sourceFile;
}

/**
 * Create a program for files that only exist in memory. Files that are not in `files` are read from disk.
 */
export function createInMemoryProgram(
  rootFiles: string[],
  files: Record<string, string>,
  compilerOptions: Record<string, unknown>,
): { program: Program; checker: Checker } {
  const snapshot = api().createSnapshot({
    createPrograms: [{ rootFiles, compilerOptions }],
    fileSystem: { kind: 'layer', files },
  });
  const [project] = snapshot.getProjects();
  return { program: project.program, checker: project.checker };
}

/**
 * The declarations of a symbol. The API hands out handles for them, which are read from the TypeScript process when
 * resolved.
 */
export function declarationsOf(symbol: Symbol): ast.Node[] {
  return symbol.declarations.flatMap((handle) => (handle.resolve() ?? []) as ast.Node);
}

/**
 * The declaration that gives a symbol its value, if it has one.
 */
export function valueDeclarationOf(symbol: Symbol): ast.Node | undefined {
  return symbol.valueDeclaration?.resolve() as ast.Node | undefined;
}

/**
 * A diagnostic for a span of a source file, with what the diagnostic formatter needs to print the code around it.
 * Like TypeScript, it shows the first two and the last two lines of a span of more than five lines.
 */
export function sourceDiagnostic(
  sourceFile: ast.SourceFile,
  pos: number,
  end: number,
  diagnostic: Pick<Diagnostic, 'category' | 'code' | 'source' | 'text'>,
): Diagnostic {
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
    fileName: sourceFile.fileName as Diagnostic['fileName'],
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
export function sortAndDeduplicateDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const compare = (a: Diagnostic, b: Diagnostic) =>
    (a.fileName ?? '').localeCompare(b.fileName ?? '') ||
    a.pos - b.pos ||
    a.end - b.end ||
    a.code - b.code ||
    a.text.localeCompare(b.text);
  const sorted = [...diagnostics].sort(compare);
  return sorted.filter((diagnostic, i) => i === 0 || compare(sorted[i - 1], diagnostic) !== 0);
}
