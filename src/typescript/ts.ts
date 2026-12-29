/**
 * The TypeScript 7 API in one place: the AST (`#typescript/ast`), the types and enums of the checker
 * (`#typescript/sync`), and the few helpers rosetta needs on top of them.
 *
 * `#typescript` is the `@typescript/native` package, see the `imports` field of package.json.
 */
import * as ast from '#typescript/ast';
import { API } from '#typescript/sync';
import type { Checker, Diagnostic, Program, Symbol } from '#typescript/sync';
import * as logging from '../logging';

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
  const closing = sharedApi;
  sharedApi = undefined;
  try {
    closing?.close();
  } catch (e) {
    // Closing first releases everything that is still held, which fails if the process is dead. It ends the process
    // even then, so there is nothing left to do.
    logging.debug(`TypeScript did not close cleanly: ${e}`);
  }
}

/**
 * Something that the TypeScript process keeps in memory until it is released
 */
export interface Disposable {
  /**
   * Release the memory. Can be called more than once, and never throws.
   */
  dispose(): void;
}

/**
 * Have the TypeScript process create something that it keeps in memory until it is released.
 *
 * If creating or releasing fails, the process is most likely dead. It is closed, so that the next use starts a new one.
 */
function hold<A extends Disposable>(create: (typescript: API) => A): { held: A } & Disposable {
  const owner = api();
  const closeOwner = () => {
    // Leave the process alone if it already replaced the one that failed
    if (sharedApi === owner) {
      closeTypeScript();
    }
  };

  let held: A;
  try {
    held = create(owner);
  } catch (e) {
    closeOwner();
    throw e;
  }

  return {
    held,
    dispose() {
      try {
        held.dispose();
      } catch (e) {
        // Not an error for the caller: everything it needed has been read already
        logging.debug(`Restarting TypeScript, because it could not release memory: ${e}`);
        closeOwner();
      }
    },
  };
}

/**
 * Parse source text that is not part of a program, and release the result after `read` is done with it.
 */
export function withSourceFile<A>(fileName: string, sourceText: string, read: (sourceFile: ast.SourceFile) => A): A {
  const { held, dispose } = hold((typescript) => typescript.createSourceFile(fileName, sourceText));
  try {
    return read(held.sourceFile);
  } finally {
    dispose();
  }
}

/**
 * Create a program for files that only exist in memory. Files that are not in `files` are read from disk.
 *
 * The program and the checker read from the TypeScript process on demand, so dispose the result after the last use of
 * either.
 */
export function createInMemoryProgram(
  rootFiles: string[],
  files: Record<string, string>,
  compilerOptions: Record<string, unknown>,
): { program: Program; checker: Checker } & Disposable {
  const { held, dispose } = hold((typescript) =>
    typescript.createSnapshot({
      createPrograms: [{ rootFiles, compilerOptions }],
      fileSystem: { kind: 'layer', files },
    }),
  );
  const [project] = held.getProjects();
  return { program: project.program, checker: project.checker, dispose };
}

/**
 * Whether the TypeScript process still answers questions about a program. It does not if the process died.
 *
 * Use this after an error, to tell a dead process from one that could not answer a single question.
 */
export function canStillRead(program: Program): boolean {
  try {
    // A small question that is always sent to the process that holds the program
    program.getConfigFileParsingDiagnostics();
    return true;
  } catch {
    return false;
  }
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
