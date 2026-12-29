import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { testSnippetLocation } from './testutil';
import { SnippetLocation, Translator, TypeScriptSnippet } from '../lib';
import { closeTypeScript } from '../lib/typescript/ts';

const originalDirectory = process.cwd();
let directory: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rosetta-library-checks-'));
  // The compiler looks for `@types` packages in the directory it was started in. There are none in this one.
  closeTypeScript();
  process.chdir(directory);
});

afterEach(() => {
  closeTypeScript();
  process.chdir(originalDirectory);
  // The compiler may still be ending. Windows can't delete the directory it was started in until it has ended.
  fs.rmSync(directory, { recursive: true, maxRetries: 5 });
});

function example(visibleSource: string, location: SnippetLocation = testSnippetLocation('example')): TypeScriptSnippet {
  return { visibleSource, location };
}

const CORRECT_EXAMPLE = example('const x: number = 1;', testSnippetLocation('correct'));

describe.each([
  {
    how: 'alone',
    translate: (snippet: TypeScriptSnippet) => {
      const translator = new Translator(true);
      return { translated: translator.translate(snippet), diagnostics: translator.diagnostics };
    },
  },
  {
    how: 'in a batch',
    translate: (snippet: TypeScriptSnippet) => {
      const translator = new Translator(true);
      const [, translated] = translator.translateSnippets([CORRECT_EXAMPLE, snippet]);
      return { translated, diagnostics: translator.diagnostics };
    },
  },
])('an example that is compiled $how', ({ translate }) => {
  test('does not compile if its only error is a missing global type', () => {
    // `Disposable` is not in the ES2022 library. It normally comes from `@types/node`.
    const { translated, diagnostics } = translate(example('declare function open(): any;\nusing file = open();'));

    expect(translated.snippet.didCompile).toBe(false);
    expect(diagnostics.map((d) => d.formattedMessage)).toEqual([
      expect.stringContaining("Cannot find global type 'Disposable'"),
    ]);
  });

  test.each<{ what: string; location: SnippetLocation }>([
    { what: 'it is a declaration file', location: { api: { api: 'file', fileName: 'types.d.ts' } } },
    {
      // TypeScript takes `lib.d.Thing-example.ts` for a declaration file as well
      what: 'it belongs to a submodule named "d"',
      location: { api: { api: 'type', fqn: 'lib.d.Thing' }, field: { field: 'example' } },
    },
  ])('does not compile if it has a type error and $what', ({ location }) => {
    const { translated, diagnostics } = translate(example('export declare const x: Missing;', location));

    expect(translated.snippet.didCompile).toBe(false);
    expect(diagnostics.map((d) => d.formattedMessage)).toEqual([expect.stringContaining("Cannot find name 'Missing'")]);
  });

  test('compiles if only the declaration file of a library has an error', () => {
    const library = path.join(directory, 'node_modules', 'library');
    fs.mkdirSync(library, { recursive: true });
    fs.writeFileSync(path.join(library, 'package.json'), '{ "name": "library", "version": "1.0.0" }');
    // `using` is not allowed in a declaration file, and needs a global type that is missing
    fs.writeFileSync(path.join(library, 'index.d.ts'), 'export declare const name: string;\nusing file = name;\n');

    const { translated, diagnostics } = translate(example("import { name } from 'library';\nconst x: string = name;"));

    expect(diagnostics).toEqual([]);
    expect(translated.snippet.didCompile).toBe(true);
  });
});
