import childProcess from 'node:child_process';

import { testSnippetLocation } from './testutil';
import { SnippetTranslator, TargetLanguage, Translator, TypeScriptSnippet } from '../lib';
import { AstRenderer } from '../lib/renderer';
import { SyntaxKindCounter } from '../lib/typescript/syntax-kind-counter';
import { closeTypeScript } from '../lib/typescript/ts';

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
