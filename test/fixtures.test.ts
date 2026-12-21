import { testSnippetLocation } from './testutil';
import { fixturize, warmFixtureCache, FixtureCache } from '../lib/fixtures';
import { SnippetParameters } from '../lib/snippet';

// `node:fs`'s exports are non-configurable, so `jest.spyOn` can't wrap them
// directly; mock the module instead and keep real behavior via `jest.fn(actual)`.
jest.mock('node:fs', () => {
  const actual = jest.requireActual('node:fs');
  return {
    ...actual,
    readFileSync: jest.fn(actual.readFileSync),
    existsSync: jest.fn(actual.existsSync),
  };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs: typeof import('node:fs') = require('node:fs');

const location = testSnippetLocation('where');

describe('fixturize', () => {
  test('snippet retains properties', () => {
    const snippet = {
      visibleSource: 'visibleSource',
      location,
      parameters: {
        [SnippetParameters.$PROJECT_DIRECTORY]: 'directory',
        [SnippetParameters.NO_FIXTURE]: '',
        key: 'value',
      },
      strict: true,
    };

    expect(fixturize(snippet)).toEqual(expect.objectContaining(snippet));
  });

  test('separates imports and declarations', () => {
    const source = `import * as ns from 'mod';
declare const mock: Tpe;
const val = new Cls();`;
    const snippet = {
      visibleSource: source,
      location,
      parameters: {
        [SnippetParameters.$PROJECT_DIRECTORY]: 'test',
      },
      strict: true,
    };

    const fixturizedSnippet = fixturize(snippet);

    expect(fixturizedSnippet.completeSource).toBe(`// Hoisted imports begin after !show marker below
/// !show
import * as ns from 'mod';
declare const mock: Tpe;
/// !hide
// Hoisted imports ended before !hide marker above
// Code snippet begins after !show marker below
/// !show

const val = new Cls();
/// !hide
// Code snippet ended before !hide marker above
`);
  });

  // https://github.com/aws/jsii-rosetta/issues/1161
  test('regression: can parse source with jsdoc annotated export', () => {
    const snippet = {
      visibleSource: `
        /**
         * JSDoc
         */
        export const foo = "bar";
      `,
      location,
      parameters: {
        [SnippetParameters.$PROJECT_DIRECTORY]: 'test',
      },
    };

    expect(fixturize(snippet)).toEqual(expect.objectContaining(snippet));
  });
});

// https://github.com/aws/jsii-rosetta/issues/1986
describe('fixture cache', () => {
  function snippetUsingDefaultFixture(fileName: string) {
    return {
      visibleSource: `const val = ${fileName};`,
      location: testSnippetLocation(fileName),
      parameters: {
        [SnippetParameters.$PROJECT_DIRECTORY]: 'test',
      },
      strict: true,
    };
  }

  const readFileSyncSpy = fs.readFileSync as jest.Mock;
  const existsSyncSpy = fs.existsSync as jest.Mock;

  beforeEach(() => {
    readFileSyncSpy.mockClear();
    existsSyncSpy.mockClear();
  });

  test('fixturize reads the fixture from disk once per call when no cache is shared', () => {
    fixturize(snippetUsingDefaultFixture('one'));
    fixturize(snippetUsingDefaultFixture('two'));

    // Two unrelated calls, each with their own default (single-use) cache,
    // so the fixture is read from disk once per call.
    expect(readFileSyncSpy).toHaveBeenCalledTimes(2);
  });

  test('fixturize reuses a shared cache across snippets that reference the same fixture', () => {
    const cache: FixtureCache = new Map();

    const first = fixturize(snippetUsingDefaultFixture('one'), false, cache);
    const second = fixturize(snippetUsingDefaultFixture('two'), false, cache);

    // Both snippets resolve to the same `test/rosetta/default.ts-fixture`,
    // so with a shared cache the file should only be read once.
    expect(readFileSyncSpy).toHaveBeenCalledTimes(1);
    expect(existsSyncSpy).toHaveBeenCalledTimes(1);

    // The substitution itself still happens correctly for both snippets.
    expect(first.completeSource).toContain('const val = one;');
    expect(second.completeSource).toContain('const val = two;');
  });

  test('warmFixtureCache lets a batch be resolved once, up front, before any fixturize call touches disk', () => {
    const cache: FixtureCache = new Map();
    const snippets = [
      snippetUsingDefaultFixture('one'),
      snippetUsingDefaultFixture('two'),
      snippetUsingDefaultFixture('three'),
    ];

    // Serial warm-up pass: resolves the shared fixture exactly once.
    for (const snippet of snippets) {
      warmFixtureCache(snippet, cache);
    }
    expect(readFileSyncSpy).toHaveBeenCalledTimes(1);

    readFileSyncSpy.mockClear();
    existsSyncSpy.mockClear();

    // Substitution pass: no further file system access, since the cache is warm.
    const results = snippets.map((snippet) => fixturize(snippet, false, cache));

    expect(readFileSyncSpy).not.toHaveBeenCalled();
    expect(existsSyncSpy).not.toHaveBeenCalled();
    expect(results.map((r) => r.completeSource)).toEqual([
      expect.stringContaining('const val = one;'),
      expect.stringContaining('const val = two;'),
      expect.stringContaining('const val = three;'),
    ]);
  });

  test('a missing fixture is cached too, so repeated lookups still only probe the file system once', () => {
    const cache: FixtureCache = new Map();
    const snippet = {
      visibleSource: 'const val = 1;',
      location: testSnippetLocation('missing'),
      parameters: {
        [SnippetParameters.$PROJECT_DIRECTORY]: 'test',
        [SnippetParameters.FIXTURE]: 'does-not-exist',
      },
      strict: true,
    };

    // loose = true, so the missing fixture doesn't throw
    fixturize(snippet, true, cache);
    fixturize(snippet, true, cache);

    expect(existsSyncSpy).toHaveBeenCalledTimes(1);
    expect(readFileSyncSpy).not.toHaveBeenCalled();
  });
});
