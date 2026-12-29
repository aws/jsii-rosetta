import childProcess from 'node:child_process';

import { testSnippetLocation } from './testutil';
import { SnippetTranslator, TargetLanguage, Translator, TypeScriptSnippet } from '../lib';
import { AstRenderer } from '../lib/renderer';
import { SyntaxKindCounter } from '../lib/typescript/syntax-kind-counter';
import { closeTypeScript, Program } from '../lib/typescript/ts';
import { TypeScriptCompiler } from '../lib/typescript/ts-compiler';

/** The compiler processes that were started during the test, the most recent one last */
let compilers: childProcess.ChildProcess[];

beforeEach(() => {
  closeTypeScript();
  compilers = [];
  const spawn = childProcess.spawn;
  jest.spyOn(childProcess, 'spawn').mockImplementation(((...args: Parameters<typeof spawn>) => {
    const child = spawn(...args);
    compilers.push(child);
    return child;
  }) as typeof spawn);
});

afterEach(() => {
  jest.restoreAllMocks();
  closeTypeScript();
});

function killCompiler() {
  compilers[compilers.length - 1].kill('SIGKILL');
}

/**
 * Run `before` once, right before the next call of a method
 */
function beforeNextCall<A extends object>(object: A, method: keyof A & string, before: () => void) {
  const original = object[method] as (...args: unknown[]) => unknown;
  jest.spyOn(object as any, method).mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
    before();
    return original.apply(this, args);
  });
}

/**
 * Replace a method of the next program that is compiled
 */
function replaceInNextProgram<K extends keyof Program>(method: K, replacement: (original: Program[K]) => unknown) {
  const compile = TypeScriptCompiler.prototype.compileBatchInMemory;
  jest
    .spyOn(TypeScriptCompiler.prototype, 'compileBatchInMemory')
    .mockImplementationOnce(function (this: TypeScriptCompiler, ...args) {
      const compilation = compile.apply(this, args);
      const original = compilation.program[method];
      Object.defineProperty(compilation.program, method, { value: replacement(original) });
      return compilation;
    });
}

/** An example that does not compile, and that is rendered without reading anything from the compiler */
const FAILING_EXAMPLE: TypeScriptSnippet = { visibleSource: 'return 5;', location: testSnippetLocation('failing') };

function example(name: string): TypeScriptSnippet {
  return { visibleSource: `console.log("${name}");`, location: testSnippetLocation(name) };
}

function translateBatch(...names: string[]) {
  const translated = new Translator(false).translateSnippets(names.map(example));
  return translated.map((t) => t.get(TargetLanguage.PYTHON)?.source);
}

test('a batch that the compiler dies before fails, and the next one uses a new compiler', () => {
  expect(translateBatch('a')).toEqual(['print("a")']);

  killCompiler();
  expect(() => translateBatch('b')).toThrow();

  expect(translateBatch('c')).toEqual(['print("c")']);
  expect(compilers).toHaveLength(2);
});

test('a batch that the compiler dies in fails with the original error, and the next one uses a new compiler', () => {
  beforeNextCall(AstRenderer.prototype, 'convert', () => {
    killCompiler();
    throw new Error('the compiler is gone');
  });

  expect(() => translateBatch('a')).toThrow('the compiler is gone');

  expect(translateBatch('b')).toEqual(['print("b")']);
  expect(compilers).toHaveLength(2);
});

test.each([
  'getGlobalDiagnostics',
  'getSyntacticDiagnostics',
  'getDeclarationDiagnostics',
  'getSemanticDiagnostics',
] as const)('an example is not taken for compiling when the compiler dies in %s', (method) => {
  replaceInNextProgram(method, (original) => (fileName: string) => {
    killCompiler();
    return original(fileName);
  });

  expect(() => new Translator(true).translate(FAILING_EXAMPLE)).toThrow();

  expect(new Translator(true).translate(FAILING_EXAMPLE).snippet.didCompile).toBe(false);
  expect(compilers).toHaveLength(2);
});

test.each([
  {
    failure: 'returns an error',
    getDiagnostics: (original: Program['getSemanticDiagnostics']) => () => original('not-in-the-program.ts'),
    logged: [[expect.stringContaining('Failed to execute getSemanticDiagnostics')]],
  },
  {
    failure: 'hits a "Debug Failure"',
    getDiagnostics: () => () => {
      throw new Error('Debug Failure. False expression.');
    },
    logged: [],
  },
])('an example is still translated when a compiler that stays alive $failure', ({ getDiagnostics, logged }) => {
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  replaceInNextProgram('getSemanticDiagnostics', getDiagnostics);

  const translated = new Translator(true).translate(example('a'));

  expect(translated.get(TargetLanguage.PYTHON)?.source).toEqual('print("a")');
  expect(consoleError.mock.calls).toEqual(logged);
  expect(translateBatch('b')).toEqual(['print("b")']);
  expect(compilers).toHaveLength(1);
});

test('translations survive when the compiler dies before it can release them, and the next batch uses a new one', () => {
  // This is the last thing that is read from a compilation
  beforeNextCall(SyntaxKindCounter.prototype, 'countKinds', killCompiler);

  expect(translateBatch('a')).toEqual(['print("a")']);
  expect(translateBatch('b')).toEqual(['print("b")']);
  expect(compilers).toHaveLength(2);
});

test('releasing compilations of a dead compiler does not stop the compiler that replaced it', () => {
  const old = [new SnippetTranslator(example('a')), new SnippetTranslator(example('b'))];
  killCompiler();
  expect(() => translateBatch('c')).toThrow();
  expect(translateBatch('d')).toEqual(['print("d")']);

  for (const translator of old) {
    translator.dispose();
  }

  expect(translateBatch('e')).toEqual(['print("e")']);
  expect(compilers).toHaveLength(2);
});

test('a dead compiler that still holds a compilation can be closed', () => {
  new SnippetTranslator(example('a'));
  killCompiler();

  closeTypeScript();

  expect(translateBatch('b')).toEqual(['print("b")']);
  expect(compilers).toHaveLength(2);
});
