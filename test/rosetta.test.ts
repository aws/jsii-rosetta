import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { fakeAssembly } from './jsii/fake-assembly';
import { testSnippetLocation } from './testutil';
import {
  RosettaTabletReader,
  LanguageTablet,
  TranslatedSnippet,
  TypeScriptSnippet,
  DEFAULT_TABLET_NAME,
  Translation,
  UnknownSnippetMode,
} from '../lib';
import { TargetLanguage } from '../lib/languages';

const SAMPLE_CODE: TypeScriptSnippet = {
  visibleSource: 'callThisFunction();',
  location: testSnippetLocation('sample'),
};

const SAMPLE_CODE_COMPILING: TypeScriptSnippet = {
  visibleSource: 'console.log("hello");',
  location: testSnippetLocation('sample'),
};

describe('Rosetta object can do live translation', () => {
  let rosetta: RosettaTabletReader;
  let translated: Translation | undefined;
  beforeEach(() => {
    // GIVEN
    rosetta = new RosettaTabletReader({
      unknownSnippets: UnknownSnippetMode.TRANSLATE,
      targetLanguages: [TargetLanguage.PYTHON],
    });

    // WHEN
    translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);
  });

  test('output is correct', () => {
    expect(translated).toMatchObject({
      source: 'call_this_function()',
      language: 'python',
    });
  });

  test('translations are added to liveTablet', () => {
    expect(rosetta.liveTablet.count).toEqual(1);
  });
});

test('Can use preloaded tablet', () => {
  // GIVEN
  const rosetta = new RosettaTabletReader();

  const tablet = new LanguageTablet();
  tablet.addSnippets(
    makeSnippet(SAMPLE_CODE, {
      python: 'Not Really Translated',
      csharp: 'Not Really Translated C#',
      java: 'Not Really Translated Java',
      go: 'Not Really Translated Go',
    }),
  );
  rosetta.addTablet(tablet);

  // WHEN
  const translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

  // THEN
  expect(translated).toMatchObject({
    source: 'Not Really Translated',
    language: 'python',
  });
});

test('Rosetta object can do live translation', () => {
  // GIVEN
  const rosetta = new RosettaTabletReader({
    unknownSnippets: UnknownSnippetMode.TRANSLATE,
    targetLanguages: [TargetLanguage.PYTHON],
  });

  // WHEN
  const translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

  // THEN
  expect(translated).toMatchObject({
    source: 'call_this_function()',
    language: 'python',
  });
});

test('Rosetta object can fail on untranslated snippet', () => {
  // GIVEN
  const rosetta = new RosettaTabletReader({
    unknownSnippets: UnknownSnippetMode.FAIL,
    targetLanguages: [TargetLanguage.PYTHON],
  });

  // WHEN
  expect(() => {
    rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);
  }).toThrow(/snippet was not found/);
});

test('Rosetta can give you an untranslated snippet back', () => {
  // GIVEN
  const rosetta = new RosettaTabletReader({
    unknownSnippets: UnknownSnippetMode.VERBATIM,
    targetLanguages: [TargetLanguage.PYTHON],
  });

  // WHEN
  const translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

  expect(translated?.source).toEqual('callThisFunction();');
});

test('Rosetta object can do translation and annotation of snippets in MarkDown', () => {
  // GIVEN
  const rosetta = new RosettaTabletReader({
    unknownSnippets: UnknownSnippetMode.TRANSLATE,
    targetLanguages: [TargetLanguage.PYTHON],
  });

  // WHEN
  const translated = rosetta.translateSnippetsInMarkdown(
    { api: 'file', fileName: 'markdown' },
    [
      '# MarkDown Translation',
      '',
      'Now follows a snippet:',
      '```ts',
      SAMPLE_CODE.visibleSource,
      '```',
      'That was it, thank you for your attention.',
    ].join('\n'),
    TargetLanguage.PYTHON,
    false,
    (trans) => {
      return {
        ...trans,
        source: `# We translated something!\n${trans.source}`,
      };
    },
  );

  // THEN
  expect(translated).toEqual(
    [
      '# MarkDown Translation',
      '',
      'Now follows a snippet:',
      '',
      '```python',
      '# We translated something!',
      'call_this_function()',
      '```',
      '',
      'That was it, thank you for your attention.',
    ].join('\n'),
  );
});

describe('Rosetta object with disclaimers', () => {
  let rosetta: RosettaTabletReader;
  beforeEach(() => {
    // GIVEN
    rosetta = new RosettaTabletReader({
      includeCompilerDiagnostics: true,
      unknownSnippets: UnknownSnippetMode.TRANSLATE,
      targetLanguages: [TargetLanguage.PYTHON],
      prefixDisclaimer: true,
    });
  });

  test('compiling source code has no disclaimer', () => {
    // WHEN
    const translated = rosetta.translateSnippet(SAMPLE_CODE_COMPILING, TargetLanguage.PYTHON);

    // THEN
    expect(translated).toMatchObject({
      source: 'print("hello")',
      language: 'python',
    });
  });

  test('noncompiling source code has disclaimer', () => {
    // WHEN
    const translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

    // THEN
    expect(translated).toMatchObject({
      source: '# Example automatically generated from non-compiling source. May contain errors.\ncall_this_function()',
      language: 'python',
    });
  });

  test('source with no compilation information has no disclaimer', () => {
    // GIVEN
    const rosettaNoCompile = new RosettaTabletReader({
      includeCompilerDiagnostics: false,
      unknownSnippets: UnknownSnippetMode.TRANSLATE,
      targetLanguages: [TargetLanguage.PYTHON],
      prefixDisclaimer: true,
    });

    // WHEN
    const translated = rosettaNoCompile.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

    // THEN
    expect(translated).toMatchObject({
      source: 'call_this_function()',
      language: 'python',
    });
  });
});

describe('with tablet files on disk', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rosetta-test-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const tablet = new LanguageTablet();
  tablet.addSnippets(
    makeSnippet(SAMPLE_CODE, {
      python: 'My Stored Translation',
      csharp: 'My Stored Translation C#',
      java: 'My Stored Translation Java',
      go: 'My Stored Translation Go',
    }),
  );

  test('Can save language tablet and load it in Rosetta class', async () => {
    // GIVEN
    await tablet.save(path.join(dir, 'test.tablet'));

    // WHEN
    const rosetta = new RosettaTabletReader();
    await rosetta.loadTabletFromFile(path.join(dir, 'test.tablet'));
    const translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

    // THEN
    expect(translated).toMatchObject({
      source: 'My Stored Translation',
      language: 'python',
    });
  });

  test('Rosetta class automatically loads default-named tablets in same directory as assembly', async () => {
    // GIVEN
    await tablet.save(path.join(dir, DEFAULT_TABLET_NAME));

    // WHEN
    const rosetta = new RosettaTabletReader();
    await rosetta.addAssembly(fakeAssembly({}), dir);
    const translated = rosetta.translateSnippet(SAMPLE_CODE, TargetLanguage.PYTHON);

    // THEN
    expect(translated).toMatchObject({
      source: 'My Stored Translation',
      language: 'python',
    });
  });
});

function makeSnippet(original: TypeScriptSnippet, translations: Record<TargetLanguage, string>) {
  const snippet = TranslatedSnippet.fromTypeScript(original);
  for (const [key, value] of Object.entries(translations)) {
    snippet.addTranslation(key as TargetLanguage, value, 'x');
  }
  return snippet;
}
