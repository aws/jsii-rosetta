import { API } from '#typescript/sync';
import type { RetainedSourceFile, Snapshot } from '#typescript/sync';

import { testSnippetLocation } from './testutil';
import {
  BatchSnippetTranslator,
  PythonVisitor,
  SnippetTranslator,
  Translator,
  translateTypeScript,
  TypeScriptSnippet,
} from '../lib';
import { translateMarkdown } from '../lib/commands/convert';
import { fixturize } from '../lib/fixtures';
import { TARGET_LANGUAGES, TargetLanguage } from '../lib/languages';
import { SnippetParameters } from '../lib/snippet';
import { closeTypeScript } from '../lib/typescript/ts';

/** Restores what `record` replaced */
const restores: Array<() => void> = [];

beforeEach(() => {
  // The recorder only sees calls on an API object that is made after it is installed
  closeTypeScript();
});

afterEach(() => {
  closeTypeScript();
  jest.restoreAllMocks();
  for (const restore of restores.splice(0)) {
    restore();
  }
});

/**
 * Record what a method of the TypeScript API returns. The API defines its methods as getters that cache the method on
 * the object, so that is what this replaces.
 */
function record<A>(method: 'createSnapshot' | 'createSourceFile', onResult: (result: A) => void = () => {}): A[] {
  const results: A[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(API.prototype, method)!;
  Object.defineProperty(API.prototype, method, {
    configurable: true,
    get(this: API) {
      const original = descriptor.get!.call(this);
      const recording = (...args: unknown[]) => {
        const result = original(...args);
        results.push(result);
        onResult(result);
        return result;
      };
      Object.defineProperty(this, method, { configurable: true, value: recording });
      return recording;
    },
  });
  restores.push(() => Object.defineProperty(API.prototype, method, descriptor));
  return results;
}

function example(name: string): TypeScriptSnippet {
  return { visibleSource: `console.log("${name}");`, location: testSnippetLocation(name) };
}

function released(snapshots: Snapshot[]) {
  return snapshots.map((snapshot) => snapshot.isDisposed());
}

describe('releases the compilation', () => {
  test('of every batch', () => {
    const snapshots = record<Snapshot>('createSnapshot');

    for (const batch of [['a', 'b'], ['c', 'd'], ['e']]) {
      const translated = new Translator(true).translateSnippets(batch.map(example));
      expect(translated.map((t) => t.get(TargetLanguage.PYTHON)?.source)).toEqual(batch.map((x) => `print("${x}")`));
    }

    expect(released(snapshots)).toEqual([true, true, true]);
  });

  test('of every example that is translated alone', () => {
    const snapshots = record<Snapshot>('createSnapshot');

    const translator = new Translator(true);
    const translated = ['a', 'b', 'c'].map((x) => translator.translate(example(x)));

    expect(translated.map((t) => t.get(TargetLanguage.PYTHON)?.source)).toEqual([
      'print("a")',
      'print("b")',
      'print("c")',
    ]);
    expect(released(snapshots)).toEqual([true, true, true]);
  });

  test('of a TypeScript file', () => {
    const snapshots = record<Snapshot>('createSnapshot');

    const result = translateTypeScript({ contents: 'const x: string = 1;', fileName: 'file.ts' }, new PythonVisitor(), {
      includeCompilerDiagnostics: true,
    });

    expect(result.translation).toEqual('x = 1');
    expect(result.diagnostics.map((d) => d.formattedMessage)).toEqual([expect.stringContaining('not assignable')]);
    expect(released(snapshots)).toEqual([true]);
  });

  test('of every example in a Markdown file', () => {
    const snapshots = record<Snapshot>('createSnapshot');

    const result = translateMarkdown(
      { contents: '```ts\nconsole.log("a");\n```\n\n```ts\nconsole.log("b");\n```\n', fileName: 'file.md' },
      new PythonVisitor(),
    );

    expect(result.translation).toContain('print("a")');
    expect(result.translation).toContain('print("b")');
    expect(released(snapshots)).toEqual([true, true]);
  });

  test('when rendering throws', () => {
    const snapshots = record<Snapshot>('createSnapshot');
    jest.spyOn(TARGET_LANGUAGES[TargetLanguage.PYTHON], 'createVisitor').mockImplementation(() => {
      throw new Error('cannot render');
    });

    expect(() => new Translator(false).translateSnippets([example('a'), example('b')])).toThrow('cannot render');
    expect(() => new Translator(false).translate(example('c'))).toThrow('cannot render');
    expect(() =>
      translateMarkdown({ contents: '```ts\nconsole.log("a");\n```\n', fileName: 'file.md' }, {
        get language(): never {
          throw new Error('cannot render');
        },
      } as any),
    ).toThrow('cannot render');

    expect(released(snapshots)).toEqual([true, true, true]);
  });

  test('when an example cannot be found back in it', () => {
    const snapshots = record<Snapshot>('createSnapshot', (snapshot) => {
      Object.defineProperty(snapshot.getProjects()[0].program, 'getSourceFile', { value: () => undefined });
    });

    expect(() => new BatchSnippetTranslator([example('a')])).toThrow(/couldn't find root file back/);

    expect(released(snapshots)).toEqual([true]);
  });

  test('when the translator of a single example cannot be constructed', () => {
    const snapshots = record<Snapshot>('createSnapshot');

    expect(
      () =>
        new SnippetTranslator(example('a'), {
          get includeCompilerDiagnostics(): never {
            throw new Error('cannot construct');
          },
        }),
    ).toThrow('cannot construct');

    expect(released(snapshots)).toEqual([true]);
  });
});

describe('dispose()', () => {
  test('of a snippet translator releases its compilation, can be called twice and keeps the diagnostics', () => {
    const snapshots = record<Snapshot>('createSnapshot');
    const translator = new SnippetTranslator(
      { ...example('a'), visibleSource: 'const x: string = 1;' },
      { includeCompilerDiagnostics: true },
    );
    translator.renderUsing(new PythonVisitor());
    expect(released(snapshots)).toEqual([false]);

    translator.dispose();
    translator.dispose();

    expect(released(snapshots)).toEqual([true]);
    expect(translator.didSuccessfullyCompile).toBe(false);
    expect(translator.diagnostics.map((d) => d.text)).toEqual([expect.stringContaining('not assignable')]);
  });

  test('of a batch translator releases its compilation and can be called twice', () => {
    const snapshots = record<Snapshot>('createSnapshot');
    const translator = new BatchSnippetTranslator([example('a'), example('b')]);
    const rendered = Array.from(translator, ([_, t]) => t.renderUsing(new PythonVisitor()));
    expect(released(snapshots)).toEqual([false]);

    translator.dispose();
    translator.dispose();

    expect(rendered).toEqual(['print("a")', 'print("b")']);
    expect(released(snapshots)).toEqual([true]);
  });
});

test('releases every file that is parsed to put an example into its fixture', () => {
  const disposed: RetainedSourceFile[] = [];
  const files = record<RetainedSourceFile>('createSourceFile', (file) => {
    const dispose = file.dispose.bind(file);
    Object.defineProperty(file, 'dispose', {
      value: () => {
        disposed.push(file);
        dispose();
      },
    });
  });

  for (const name of ['a', 'b', 'c']) {
    const { completeSource } = fixturize({
      ...example(name),
      // This package has a default fixture in `test/rosetta`
      parameters: { [SnippetParameters.$PROJECT_DIRECTORY]: 'test' },
    });
    expect(completeSource).toContain(`console.log("${name}");`);
  }

  expect(files).toHaveLength(3);
  expect(disposed).toEqual(files);
});
