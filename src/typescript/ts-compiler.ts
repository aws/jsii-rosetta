import * as path from 'node:path';
import * as ts from './ts';

export class TypeScriptCompiler {
  /**
   * Compile source files that only exist in memory. Modules they import are read from disk, relative to
   * `currentDirectory`.
   *
   * Dispose the result after the last use of it.
   */
  public compileBatchInMemory(
    sources: Array<{ filename: string; contents: string }>,
    currentDirectory: string = process.cwd(),
  ): BatchCompilationResult {
    const files: Record<string, string> = {};
    const filenames = sources.map((source) => {
      const filename = path.resolve(
        currentDirectory,
        source.filename.endsWith('.ts') ? source.filename : `${source.filename}.ts`,
      );
      // Append empty export to make each file a module with isolated scope.
      // Without this, TypeScript treats all files in the same compilation as scripts
      // sharing a global scope, causing "Cannot redeclare block-scoped variable" errors
      // when multiple snippets use the same variable names.
      // We use export {} instead of putting snippets in separate directories because
      // that would break relative import paths within snippets.
      // Appended (not prepended) to preserve line numbers for error reporting.
      // Hide the export statement from translation since it's synthetic
      files[filename] = `${source.contents}\n/// !hide\nexport {};\n/// !show\n`;
      return filename;
    });

    const { program, checker, dispose } = ts.createInMemoryProgram(filenames, files, {
      ...STANDARD_COMPILER_OPTIONS,
      // With TypeScript 7, `getGlobalDiagnostics` checks every file of the program: the examples and the declaration
      // files of the libraries they import. Checking the libraries takes much longer, so `skipLibCheck` skips all
      // declaration files. An example can count as a declaration file too, because of its name (see
      // `isDeclarationFile`). Skipping it would hide its errors, so in that case nothing is skipped.
      skipLibCheck: !filenames.some(isDeclarationFile),
    });

    try {
      const rootFiles = filenames.map((filename) => {
        const rootFile = program.getSourceFile(filename);
        if (rootFile == null) {
          throw new Error(`Oopsie -- couldn't find root file back: ${filename}`);
        }
        return rootFile;
      });

      return { program, checker, rootFiles, dispose };
    } catch (e) {
      dispose();
      throw e;
    }
  }
}

/**
 * Whether TypeScript takes a file with a name that ends in `.ts` for a declaration file. That includes names like
 * `file.d.css.ts`, and so also `library.d.Thing-example.ts`.
 */
function isDeclarationFile(filename: string): boolean {
  return path.basename(filename).includes('.d.');
}

export interface CompilationResult {
  program: ts.Program;
  checker: ts.Checker;
  rootFile: ts.SourceFile;
}

export interface BatchCompilationResult extends ts.Disposable {
  program: ts.Program;
  checker: ts.Checker;
  rootFiles: ts.SourceFile[];
}

export const STANDARD_COMPILER_OPTIONS = {
  alwaysStrict: true,
  declaration: true,
  declarationMap: true,
  experimentalDecorators: true,
  inlineSourceMap: true,
  inlineSources: true,
  lib: ['lib.es2022.d.ts'],
  module: ts.ModuleKind.Node16,
  moduleResolution: ts.ModuleResolutionKind.Node16,
  noEmitOnError: true,
  noFallthroughCasesInSwitch: true,
  noImplicitAny: true,
  noImplicitReturns: true,
  noImplicitThis: true,
  noUnusedLocals: false, // Important, becomes super annoying without this
  noUnusedParameters: false, // Important, becomes super annoying without this
  resolveJsonModule: true,
  // TypeScript 6.0 defaults `types` to [] which prevents auto-discovery of @types/*
  // We need ambient types (e.g. @types/node for `console`) to be available
  types: ['*'],
  strict: true,
  strictNullChecks: true,
  strictPropertyInitialization: true,
  stripInternal: true,
  target: ts.ScriptTarget.ES2022,
};
