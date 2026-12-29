import * as fs from 'node:fs';
import * as path from 'node:path';
import { SPEC_FILE_NAME_COMPRESSED } from '@jsii/spec';
import { compileJsiiForTest } from 'jsii';

import {
  LanguageTablet,
  RosettaTranslator,
  RosettaTranslatorOptions,
  DEFAULT_TABLET_NAME,
  TranslatedSnippet,
  TypeScriptSnippet,
  typeScriptSnippetFromVisibleSource,
  DEFAULT_TABLET_NAME_COMPRESSED,
} from '../../lib';
import * as extract from '../../lib/commands/extract';
import { loadAssemblies } from '../../lib/jsii/assemblies';
import { TARGET_LANGUAGES } from '../../lib/languages';
import * as logging from '../../lib/logging';
import { pathExists } from '../../lib/util';
import { TestJsiiModule, DUMMY_JSII_CONFIG, testSnippetLocation } from '../testutil';

// One of these tests needs to download aws-cdk-lib from the internet, ample time
jest.setTimeout(120_000);

const DUMMY_README = `
  Here is an example of how to use ClassA:

  \`\`\`ts
  import * as ass from 'my_assembly';
  const aClass = new ass.ClassA();
  aClass.someMethod();
  \`\`\`
`;

const defaultExtractOptions = {
  includeCompilerDiagnostics: false,
  validateAssemblies: false,
};

let assembly: TestJsiiModule;
beforeEach(() => {
  // Create an assembly in a temp directory
  assembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      export class ClassA {
        public someMethod() {
        }
      }
      export class ClassB {
        public anotherMethod() {
        }
      }
      `,
      'README.md': DUMMY_README,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
    },
  );
});

afterEach(() => assembly.cleanup());

test('extract samples from test assembly', async () => {
  const cacheToFile = path.join(assembly.moduleDirectory, 'test.tabl.json');
  await extract.extractSnippets([assembly.moduleDirectory], {
    cacheToFile,
    ...defaultExtractOptions,
  });

  const tablet = new LanguageTablet();
  await tablet.load(cacheToFile);

  expect(tablet.snippetKeys.length).toEqual(1);
  expect(tablet.compressedSource).toBeFalsy();
});

test('cached fingerprints get updated', async () => {
  // This is to recreate a real-life failure condition, slightly differently.
  // Real scenario:
  // 1. Cache snippet gets written
  // 2. Type changed without changing example -> fingerprint invalidated
  // 3. Rosetta doesn't re-use the cached snippet because of the fingerprint, so translates
  // 4. When writing to the cache again, the fingerprint isn't updated so the snippet stays dirty forever
  //
  // Test recreation (without invalidating the upstream type)
  // 1. Cache snippet gets written
  // 2. We go into the cache file and manually change the fingerprint to something else
  // 3. The same
  // 4. We assert that the fingerprint is updated in the cache

  const cacheFile = path.join(assembly.moduleDirectory, 'test.tabl.json');

  // 1.
  await extract.extractSnippets([assembly.moduleDirectory], {
    cacheToFile: cacheFile,
    ...defaultExtractOptions,
  });

  // 2.
  const tablet = new LanguageTablet();
  await tablet.load(cacheFile);

  const someKey = Array.from(tablet.snippetKeys)[0];
  const actualFingerprint = tablet.tryGetSnippet(someKey)!.snippet.fqnsFingerprint;
  mutable(tablet.tryGetSnippet(someKey)!.snippet).fqnsFingerprint = '**bogus**';
  await tablet.save(cacheFile);

  // 3.
  await extract.extractSnippets([assembly.moduleDirectory], {
    cacheFromFile: cacheFile,
    cacheToFile: cacheFile,
    ...defaultExtractOptions,
  });

  // 4.
  const tablet2 = new LanguageTablet();
  await tablet2.load(cacheFile);
  expect(tablet2.tryGetSnippet(someKey)?.snippet.fqnsFingerprint).toEqual(actualFingerprint);
});

test('extract can compress cached tablet file', async () => {
  const compressedCacheFile = path.join(assembly.moduleDirectory, 'test.tabl.gz');
  await extract.extractSnippets([assembly.moduleDirectory], {
    cacheToFile: compressedCacheFile,
    compressCacheToFile: true,
    ...defaultExtractOptions,
  });

  const tablet = new LanguageTablet();
  await tablet.load(compressedCacheFile);

  expect(tablet.snippetKeys.length).toEqual(1);
  expect(tablet.compressedSource).toBeTruthy();
});

test('extract can compress implicit tablet file', async () => {
  await extract.extractSnippets([assembly.moduleDirectory], {
    ...defaultExtractOptions,
    compressTablet: true,
  });

  const compImplicitTablet = path.join(assembly.moduleDirectory, DEFAULT_TABLET_NAME_COMPRESSED);
  expect(fs.existsSync(compImplicitTablet)).toBeTruthy();
  expect(fs.existsSync(path.join(assembly.moduleDirectory, DEFAULT_TABLET_NAME))).toBeFalsy();

  const tablet = new LanguageTablet();
  await tablet.load(compImplicitTablet);
  expect(tablet.snippetKeys.length).toEqual(1);
});

describe('extract behavior regarding compressing implicit tablets', () => {
  function hasCompressedDefaultTablet(directory: string) {
    return (
      fs.existsSync(path.join(directory, DEFAULT_TABLET_NAME_COMPRESSED)) &&
      !fs.existsSync(path.join(directory, DEFAULT_TABLET_NAME))
    );
  }

  function hasUncompressedDefaultTablet(directory: string) {
    return (
      !fs.existsSync(path.join(directory, DEFAULT_TABLET_NAME_COMPRESSED)) &&
      fs.existsSync(path.join(directory, DEFAULT_TABLET_NAME))
    );
  }

  function hasBothDefaultTablets(directory: string) {
    return (
      fs.existsSync(path.join(directory, DEFAULT_TABLET_NAME_COMPRESSED)) &&
      fs.existsSync(path.join(directory, DEFAULT_TABLET_NAME))
    );
  }

  test('preserve uncompressed tablet by default', async () => {
    // Run extract with compressTablet = false to create .jsii.tabl.json file
    await extract.extractSnippets([assembly.moduleDirectory], {
      ...defaultExtractOptions,
      compressTablet: false,
    });

    expect(hasUncompressedDefaultTablet(assembly.moduleDirectory)).toBeTruthy();

    await extract.extractSnippets([assembly.moduleDirectory], {
      ...defaultExtractOptions,
    });

    expect(hasUncompressedDefaultTablet(assembly.moduleDirectory)).toBeTruthy();
  });

  test('preserve compressed tablet by default', async () => {
    // Run extract with compressTablet = true to create .jsii.tabl.json.gz file
    await extract.extractSnippets([assembly.moduleDirectory], {
      ...defaultExtractOptions,
      compressTablet: true,
    });

    expect(hasCompressedDefaultTablet(assembly.moduleDirectory)).toBeTruthy();

    await extract.extractSnippets([assembly.moduleDirectory], {
      ...defaultExtractOptions,
    });

    expect(hasCompressedDefaultTablet(assembly.moduleDirectory)).toBeTruthy();
  });

  test('respects the explicit call to compress the tablet', async () => {
    // Run extract with compressTablet = false to create .jsii.tabl.json file
    await extract.extractSnippets([assembly.moduleDirectory], {
      ...defaultExtractOptions,
      compressTablet: false,
    });

    expect(hasUncompressedDefaultTablet(assembly.moduleDirectory)).toBeTruthy();

    await extract.extractSnippets([assembly.moduleDirectory], {
      ...defaultExtractOptions,
      compressTablet: true,
    });

    expect(hasBothDefaultTablets(assembly.moduleDirectory)).toBeTruthy();
  });
});

test('extract works from compressed test assembly', async () => {
  const compressedAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      export class ClassA {
        public someMethod() {
        }
      }
      export class ClassB {
        public anotherMethod() {
        }
      }
      `,
      'README.md': DUMMY_README,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
    },
    {
      compressAssembly: true,
    },
  );

  try {
    // assert that assembly is zipped
    expect(fs.existsSync(path.join(compressedAssembly.moduleDirectory, SPEC_FILE_NAME_COMPRESSED))).toBeTruthy();

    // behavior is as expected
    const cacheToFile = path.join(compressedAssembly.moduleDirectory, 'test.tabl.json');
    await extract.extractSnippets([compressedAssembly.moduleDirectory], {
      cacheToFile,
      ...defaultExtractOptions,
    });

    const tablet = new LanguageTablet();
    await tablet.load(cacheToFile);
    expect(tablet.snippetKeys.length).toEqual(1);
  } finally {
    compressedAssembly.cleanup();
  }
});

describe('with cache file', () => {
  let cacheTabletFile: string;
  beforeEach(async () => {
    cacheTabletFile = path.join(assembly.moduleDirectory, 'cache.tabl.json');
    await extract.extractSnippets([assembly.moduleDirectory], {
      cacheToFile: cacheTabletFile,
      ...defaultExtractOptions,
    });
  });

  async function givenThatDefaultTabletDoesNotExist() {
    await fs.promises.unlink(path.join(assembly.moduleDirectory, DEFAULT_TABLET_NAME));
  }

  describe('translation does not happen ', () => {
    test('if it can be read from cache', async () => {
      const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

      // GIVEN
      await givenThatDefaultTabletDoesNotExist();

      // WHEN
      await extract.extractSnippets([assembly.moduleDirectory], {
        cacheToFile: path.join(assembly.moduleDirectory, 'dummy.tabl.json'),
        cacheFromFile: cacheTabletFile,
        translatorFactory: (o) => new MockTranslator(o, translationFunction),
        ...defaultExtractOptions,
      });

      expect(translationFunction).not.toHaveBeenCalled();
    });

    test('because output file acts as cache', async () => {
      const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

      // GIVEN
      await givenThatDefaultTabletDoesNotExist();

      // WHEN
      await extract.extractSnippets([assembly.moduleDirectory], {
        cacheFromFile: cacheTabletFile,
        translatorFactory: (o) => new MockTranslator(o, translationFunction),
        ...defaultExtractOptions,
      });

      expect(translationFunction).not.toHaveBeenCalled();
    });

    test('because default tablet file acts as cache', async () => {
      const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

      // WHEN
      await extract.extractSnippets([assembly.moduleDirectory], {
        translatorFactory: (o) => new MockTranslator(o, translationFunction),
        ...defaultExtractOptions,
      });

      expect(translationFunction).not.toHaveBeenCalled();
    });
  });

  test('translation does happen if translator version is different', async () => {
    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

    // GIVEN
    await givenThatDefaultTabletDoesNotExist();

    // WHEN
    const oldJavaVersion = TARGET_LANGUAGES.java.version;
    (TARGET_LANGUAGES.java as any).version = '999';
    try {
      await extract.extractSnippets([assembly.moduleDirectory], {
        cacheToFile: path.join(assembly.moduleDirectory, 'dummy.tabl.json'),
        cacheFromFile: cacheTabletFile,
        translatorFactory: (o) => new MockTranslator(o, translationFunction),
        ...defaultExtractOptions,
      });

      expect(translationFunction).toHaveBeenCalled();
    } finally {
      (TARGET_LANGUAGES.java as any).version = oldJavaVersion;
    }
  });

  test('both default and explicit tablet are written', async () => {
    // WHEN
    await extract.extractSnippets([assembly.moduleDirectory], {
      cacheToFile: path.join(assembly.moduleDirectory, 'dummy.tabl.json'),
      ...defaultExtractOptions,
    });

    // THEN
    expect(await pathExists(path.join(assembly.moduleDirectory, 'dummy.tabl.json'))).toBeTruthy();
    expect(await pathExists(path.join(assembly.moduleDirectory, '.jsii.tabl.json'))).toBeTruthy();
  });

  describe('when the cache output tablet has unrelated snippets', () => {
    let cacheToFile: string;
    beforeEach(async () => {
      cacheToFile = path.join(assembly.moduleDirectory, 'dummy.tabl.json');

      const tbl = new LanguageTablet();
      tbl.addSnippets(bogusTranslatedSnippet());
      await tbl.save(cacheToFile);
    });

    test('it is not trimmed by default', async () => {
      // WHEN
      await extract.extractSnippets([assembly.moduleDirectory], {
        cacheToFile,
        ...defaultExtractOptions,
      });

      // THEN
      const cacheTablet = await LanguageTablet.fromFile(cacheToFile);

      expect(cacheTablet.count).toEqual(2);
    });

    test('it can be trimmed with an option', async () => {
      // WHEN
      await extract.extractSnippets([assembly.moduleDirectory], {
        cacheToFile,
        trimCache: true,
        ...defaultExtractOptions,
      });

      // THEN
      const cacheTablet = await LanguageTablet.fromFile(cacheToFile);

      expect(cacheTablet.count).toEqual(1);
    });
  });

  test('default tablet is always trimmed', async () => {
    const defaultTabletFile = path.join(assembly.moduleDirectory, DEFAULT_TABLET_NAME);

    // GIVEN - the '.jsii.tabl.json' file contains something already
    const tbl = new LanguageTablet();
    tbl.addSnippets(bogusTranslatedSnippet());
    await tbl.save(defaultTabletFile);

    // WHEN - we run extract
    await extract.extractSnippets([assembly.moduleDirectory], defaultExtractOptions);

    // THEN - the default tablet file now only contains one snippet, the new one
    const defaultTablet = await LanguageTablet.fromFile(defaultTabletFile);

    expect(defaultTablet.translatedSnippets.map((s) => s.snippet.location)).toEqual([
      {
        api: { api: 'moduleReadme', moduleFqn: 'my_assembly' },
        field: { field: 'markdown', line: 4 },
      },
    ]);
  });

  test('existing tablet is updated when assembly changes', async () => {
    // Modify the assembly with a new example
    assembly.assembly.types!['my_assembly.ClassB'].docs = {
      example: 'ClassB.anotherMethod();',
    };
    assembly.updateAssembly();

    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

    await extract.extractSnippets([assembly.moduleDirectory], {
      cacheToFile: cacheTabletFile,
      translatorFactory: (o) => new MockTranslator(o, translationFunction),
      ...defaultExtractOptions,
    });

    // There are two examples, one should be cached and the other should be translated
    expect(translationFunction).toHaveBeenCalledTimes(1);
  });

  test('compiler diagnostics property is passed on', async () => {
    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

    await extract.extractSnippets([assembly.moduleDirectory], {
      cacheToFile: path.join(assembly.moduleDirectory, 'dummy.tabl.json'),
      validateAssemblies: false,
      includeCompilerDiagnostics: true,
      translatorFactory: (o) => {
        expect(o.includeCompilerDiagnostics).toEqual(true);
        return new MockTranslator(o, translationFunction);
      },
    });
  });

  test('batch size is passed to translator', async () => {
    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });

    // GIVEN - remove default tablet so translation actually happens
    await givenThatDefaultTabletDoesNotExist();

    await extract.extractSnippets([assembly.moduleDirectory], {
      cacheToFile: path.join(assembly.moduleDirectory, 'dummy.tabl.json'),
      validateAssemblies: false,
      batchSize: 500,
      translatorFactory: (o) => new MockTranslator(o, translationFunction),
    });

    expect(translationFunction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ batchSize: 500 }));
  });
});

describe('non-compiling cached examples', () => {
  let otherAssembly: TestJsiiModule;
  let cacheToFile: string;
  beforeEach(async () => {
    // Create an assembly in a temp directory
    otherAssembly = TestJsiiModule.fromSource(
      {
        'index.ts': `
        export class ClassA {
          /**
           * Some method
           * @example x
           */
          public someMethod() {
          }
        }
        `,
      },
      {
        name: 'my_assembly',
        jsii: DUMMY_JSII_CONFIG,
      },
    );

    // add non-compiling snippet to cache
    cacheToFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');
    await extract.extractSnippets([otherAssembly.moduleDirectory], {
      cacheToFile,
      includeCompilerDiagnostics: true,
      validateAssemblies: false,
    });

    const tablet = await LanguageTablet.fromFile(cacheToFile);
    expect(tablet.count).toEqual(1);
    const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
    expect(tr?.snippet.didCompile).toBeFalsy();
  });

  afterEach(() => assembly.cleanup());

  test('are ignored with strict mode', async () => {
    // second run of extract snippets should still evaluate the snippet
    // even though it is present in the cache
    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });
    await extract.extractSnippets([otherAssembly.moduleDirectory], {
      cacheToFile,
      cacheFromFile: cacheToFile,
      includeCompilerDiagnostics: true,
      validateAssemblies: false,
      translatorFactory: (o) => new MockTranslator(o, translationFunction),
    });

    expect(translationFunction).toHaveBeenCalledTimes(1);
  });

  test('are utilized with strict mode off', async () => {
    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });
    await extract.extractSnippets([otherAssembly.moduleDirectory], {
      cacheToFile,
      cacheFromFile: cacheToFile,
      includeCompilerDiagnostics: false,
      validateAssemblies: false,
      translatorFactory: (o) => new MockTranslator(o, translationFunction),
    });

    expect(translationFunction).toHaveBeenCalledTimes(0);
  });
});

test('do not ignore example strings', async () => {
  // Create an assembly in a temp directory
  const otherAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      export class ClassA {
        /**
         * Some method
         * @example x
         */
        public someMethod() {
        }
      }
      `,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
    },
  );
  try {
    const cacheToFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');
    await extract.extractSnippets([otherAssembly.moduleDirectory], {
      cacheToFile,
      ...defaultExtractOptions,
    });

    const tablet = await LanguageTablet.fromFile(cacheToFile);
    expect(tablet.count).toEqual(1);
    const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
    expect(tr?.originalSource.source).toEqual('x');
  } finally {
    otherAssembly.cleanup();
  }
});

describe('can find fqns via symbolId when ', () => {
  test('there is an outDir', async () => {
    const outDir = 'jsii-outDir';
    const otherAssembly = createAssemblyWithDirectories(undefined, outDir);
    try {
      const outputFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');
      await extract.extractSnippets([otherAssembly.moduleDirectory], {
        cacheToFile: outputFile,
        ...defaultExtractOptions,
      });

      const tablet = await LanguageTablet.fromFile(outputFile);
      const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
      expect(tr?.fqnsReferenced()).toEqual(['my_assembly.ClassA']);
    } finally {
      otherAssembly.cleanup();
    }
  });

  test('there is an outDir and rootDir', async () => {
    const outDir = 'jsii-outDir';
    const rootDir = '.';
    const otherAssembly = createAssemblyWithDirectories(rootDir, outDir);
    try {
      const outputFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');
      await extract.extractSnippets([otherAssembly.moduleDirectory], {
        cacheToFile: outputFile,
        ...defaultExtractOptions,
      });

      const tablet = await LanguageTablet.fromFile(outputFile);
      const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
      expect(tr?.fqnsReferenced()).toEqual(['my_assembly.ClassA']);
    } finally {
      otherAssembly.cleanup();
    }
  });

  test('there is no jsii.tsc in package.json (package uses jsii.tsconfig)', async () => {
    const outDir = 'jsii-outDir';
    const otherAssembly = createAssemblyWithDirectories(undefined, outDir);
    try {
      // Simulate a package that manages its own tsconfig.json (`jsii.tsconfig`):
      // no `jsii.tsc` in package.json, and no tsconfig.json published to npm.
      // The assembly still records `metadata.tscRootDir`, but make sure it does
      // not record `metadata.tscOutDir` (newer compilers may write it, and this
      // test must exercise the heuristic used for assemblies that lack it).
      const packageJsonPath = path.join(otherAssembly.moduleDirectory, 'package.json');
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
      delete packageJson.jsii.tsc;
      packageJson.jsii.tsconfig = 'tsconfig.json';
      fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2));

      delete (otherAssembly.assembly.metadata as any)?.tscOutDir;
      otherAssembly.updateAssembly();

      const outputFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');
      await extract.extractSnippets([otherAssembly.moduleDirectory], {
        cacheToFile: outputFile,
        ...defaultExtractOptions,
      });

      const tablet = await LanguageTablet.fromFile(outputFile);
      const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
      expect(tr?.fqnsReferenced()).toEqual(['my_assembly.ClassA']);
    } finally {
      otherAssembly.cleanup();
    }
  });

  test('outDir is only recorded in assembly metadata (tscOutDir)', async () => {
    const outDir = 'jsii-outDir';
    const otherAssembly = createAssemblyWithDirectories(undefined, outDir);
    try {
      // Simulate a `jsii.tsconfig` package built by a jsii compiler that
      // records `tscOutDir` in the assembly metadata (symmetric with
      // `tscRootDir`): no `jsii.tsc` in package.json, but the assembly
      // carries the exact outDir.
      const packageJsonPath = path.join(otherAssembly.moduleDirectory, 'package.json');
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
      delete packageJson.jsii.tsc;
      packageJson.jsii.tsconfig = 'tsconfig.json';
      fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2));

      (otherAssembly.assembly.metadata as any).tscOutDir = outDir;
      otherAssembly.updateAssembly();

      const outputFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');
      await extract.extractSnippets([otherAssembly.moduleDirectory], {
        cacheToFile: outputFile,
        ...defaultExtractOptions,
      });

      const tablet = await LanguageTablet.fromFile(outputFile);
      const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
      expect(tr?.fqnsReferenced()).toEqual(['my_assembly.ClassA']);
    } finally {
      otherAssembly.cleanup();
    }
  });

  test('warns when the symbol id cannot be resolved at all', async () => {
    const outDir = 'jsii-outDir';
    const otherAssembly = createAssemblyWithDirectories(undefined, outDir);
    const warningSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Remove every source of outDir/rootDir information: resolution is now impossible
      const packageJsonPath = path.join(otherAssembly.moduleDirectory, 'package.json');
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
      delete packageJson.jsii.tsc;
      fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2));

      delete (otherAssembly.assembly.metadata as any)?.tscRootDir;
      delete (otherAssembly.assembly.metadata as any)?.tscOutDir;
      otherAssembly.updateAssembly();

      // Translate in-process so we can observe the warning
      otherAssembly.translateHere(`
        import { ClassA } from 'my_assembly';
        new ClassA();
      `);

      expect(warningSpy).toHaveBeenCalledWith(expect.stringContaining('Could not resolve symbol id'));
    } finally {
      warningSpy.mockRestore();
      otherAssembly.cleanup();
    }
  });
});

test('extract and infuse in one command', async () => {
  const cacheToFile = path.join(assembly.moduleDirectory, 'test.tabl.json');
  await extract.extractAndInfuse([assembly.moduleDirectory], {
    cacheToFile,
    ...defaultExtractOptions,
  });

  const tablet = new LanguageTablet();
  await tablet.load(cacheToFile);

  // extract works as expected, with a caveat
  // the infuse part of this call will re-insert the example back
  // into the tablet under a new key and new location.
  // so we confirm that the locations of the snippets are as expected.
  expect(tablet.snippetKeys.length).toEqual(2);
  const locations = new Set();
  for (const key of tablet.snippetKeys) {
    locations.add(tablet.tryGetSnippet(key)?.snippet.location.api.api);
  }
  expect(locations).toContain('type');
  expect(locations).toContain('moduleReadme');

  const assemblies = loadAssemblies([assembly.moduleDirectory], false);
  const types = assemblies[0].assembly.types;

  // infuse works as expected
  expect(types).toBeDefined();
  expect(types!['my_assembly.ClassA'].docs?.example).toBeDefined();
});

describe('infused examples', () => {
  let infusedAssembly: TestJsiiModule;
  beforeEach(() => {
    infusedAssembly = TestJsiiModule.fromSource(
      {
        'index.ts': `
        /**
         * ClassA
         *
         * @exampleMetadata infused
         * @example x
         */
        export class ClassA {
          public someMethod() {
          }
        }
        `,
      },
      {
        name: 'my_assembly',
        jsii: DUMMY_JSII_CONFIG,
      },
    );
  });

  afterEach(() => {
    infusedAssembly.cleanup();
  });

  test('always returned from cache', async () => {
    const cacheFile = path.join(infusedAssembly.moduleDirectory, 'test.tabl.json');

    // Cache to file
    await extract.extractSnippets([infusedAssembly.moduleDirectory], {
      cacheToFile: cacheFile,
      ...defaultExtractOptions,
    });

    // Update the example with a fixture that would fail compilation
    // Nothing like this should happen in practice
    infusedAssembly.assembly.types!['my_assembly.ClassA'].docs!.custom!.exampleMetadata =
      'infused fixture=myfix.ts-fixture';
    infusedAssembly.updateAssembly();

    // Expect to return cached snippet regardless of change
    // No compilation should happen
    const translationFunction = jest.fn().mockResolvedValue({ diagnostics: [], translatedSnippets: [] });
    await extract.extractSnippets([infusedAssembly.moduleDirectory], {
      cacheFromFile: cacheFile,
      ...defaultExtractOptions,
      translatorFactory: (o) => new MockTranslator(o, translationFunction),
    });

    expect(translationFunction).not.toHaveBeenCalled();
  });

  test('skip loose mode', async () => {
    // Remove infused for now and add lit metadata that should fail
    infusedAssembly.assembly.types!['my_assembly.ClassA'].docs!.custom!.exampleMetadata = 'lit=integ.test.ts';
    infusedAssembly.updateAssembly();

    const cacheToFile = path.join(infusedAssembly.moduleDirectory, 'test.tabl.json');

    // Without exampleMetadata infused, expect an error
    await expect(
      extract.extractSnippets([infusedAssembly.moduleDirectory], {
        cacheToFile,
        ...defaultExtractOptions,
      }),
    ).rejects.toThrow(/Sample uses literate source/);

    // Add infused to metadata and update assembly
    infusedAssembly.assembly.types!['my_assembly.ClassA'].docs!.custom!.exampleMetadata = 'lit=integ.test.ts infused';
    infusedAssembly.updateAssembly();

    // Expect same function call to succeed now
    await extract.extractSnippets([infusedAssembly.moduleDirectory], {
      cacheToFile,
      ...defaultExtractOptions,
    });

    const tablet = await LanguageTablet.fromFile(cacheToFile);
    expect(tablet.count).toEqual(1);
    const tr = tablet.tryGetSnippet(tablet.snippetKeys[0]);
    expect(tr?.originalSource.source).toEqual('x');
  });
});

test('can use additional dependencies from monorepo', async () => {
  logging.configure({ level: logging.Level.QUIET });
  const asm = TestJsiiModule.fromSource(
    {
      'index.ts': `
        /**
         * Class to hold values
         *
         * @example
         * import { ValueHolder } from 'my_assembly';
         * import { SomeClass } from 'otherModule';
         * new ValueHolder(new SomeClass());
         */
        export class ValueHolder {
          constructor(public readonly theValue: any) { }
        }
      `,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
      jsiiRosetta: {
        exampleDependencies: {
          // This relies on the fact that Rosetta will find the package in the monorepo
          otherModule: '*',
        },
      },
    },
  );
  try {
    // GIVEN - install some random other module
    asm.workspace.addDependency(
      compileJsiiForTest(
        {
          'index.ts': 'export class SomeClass { }',
        },
        {
          packageJson: {
            name: 'otherModule',
          },
        },
      ),
    );
    // GIVEN - a lerna.json that would find that package
    await fs.promises.writeFile(
      path.join(asm.workspaceDirectory, 'lerna.json'),
      JSON.stringify({
        packages: ['node_modules/*'],
      }),
    );

    // WHEN
    await extract.extractSnippets([asm.moduleDirectory], defaultExtractOptions);
    // THEN -- did not throw an error
  } finally {
    asm.cleanup();
  }
});

test('can use additional dependencies from NPM', async () => {
  const asm = TestJsiiModule.fromSource(
    {
      'index.ts': `
        /**
         * Class to hold values
         *
         * @example
         * import { ValueHolder } from 'my_assembly';
         * import { ConstructOrder } from 'constructs';
         * new ValueHolder(ConstructOrder.PREORDER);
         */
        export class ValueHolder {
          constructor(public readonly theValue: any) { }
        }
      `,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
      jsiiRosetta: {
        exampleDependencies: {
          // This relies on the fact that Rosetta will find the package in the monorepo
          constructs: '^10.0.0',
        },
      },
    },
  );
  try {
    // WHEN
    await extract.extractSnippets([asm.moduleDirectory], defaultExtractOptions);
    // THEN -- did not throw an error
  } finally {
    asm.cleanup();
  }
});

test('infused examples have no diagnostics', async () => {
  const otherAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      /**
       * ClassA
       *
       * @exampleMetadata infused
       * @example x
       */
      export class ClassA {
        public someMethod() {
        }
      }
      `,
    },
    {
      name: 'my_assembly',
      jsii: {
        ...DUMMY_JSII_CONFIG,
      },
    },
  );
  try {
    const cacheToFile = path.join(otherAssembly.moduleDirectory, 'test.tabl.json');

    const results = await extract.extractSnippets([otherAssembly.moduleDirectory], {
      cacheToFile,
      includeCompilerDiagnostics: true,
      loose: false,
    });

    expect(results.diagnostics).toEqual([]);
  } finally {
    otherAssembly.cleanup();
  }
});

test('batch compilation works with multiple snippets', async () => {
  const batchAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      /**
       * ClassA with example
       *
       * @example
       * import * as ass from 'my_assembly';
       * new ass.ClassA().methodA();
       */
      export class ClassA {
        public methodA() {}
      }

      /**
       * ClassB with example
       *
       * @example
       * import * as ass from 'my_assembly';
       * new ass.ClassB().methodB();
       */
      export class ClassB {
        public methodB() {}
      }

      /**
       * ClassC with example
       *
       * @example
       * import * as ass from 'my_assembly';
       * new ass.ClassC().methodC();
       */
      export class ClassC {
        public methodC() {}
      }
      `,
      'README.md': `
  Here is an example of how to use ClassA:

  \`\`\`ts
  import * as ass from 'my_assembly';
  const aClass = new ass.ClassA();
  aClass.methodA();
  \`\`\`
`,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
    },
  );

  try {
    const cacheToFile = path.join(batchAssembly.moduleDirectory, 'batch.tabl.json');

    // Extract with batch size of 2
    const results = await extract.extractSnippets([batchAssembly.moduleDirectory], {
      cacheToFile,
      batchSize: 2,
      includeCompilerDiagnostics: true,
      validateAssemblies: false,
    });

    const tablet = await LanguageTablet.fromFile(cacheToFile);

    // Should have 4 snippets (3 from classes + 1 from README)
    expect(tablet.snippetKeys.length).toEqual(4);

    // Verify that snippets were processed (don't check didCompile since it depends on includeCompilerDiagnostics)
    for (const key of tablet.snippetKeys) {
      const snippet = tablet.tryGetSnippet(key);
      expect(snippet).toBeDefined();
      expect(snippet?.originalSource.source).toBeDefined();
    }

    // Should have no errors
    expect(results.diagnostics.filter((d) => d.isError)).toEqual([]);
  } finally {
    batchAssembly.cleanup();
  }
});

test('example can successfully use a jsii package from the interwebs', async () => {
  // GIVEN
  const otherAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      /**
       * ClassA
       *
       * @example
       * import { Construct } from 'constructs';
       * import { SampleRepository } from 'construct-hub-probe';
       *
       * declare const stack: Construct;
       *
       * new SampleRepository(stack, 'Repo', { name: 'hiii' });
       */
      export class ClassA {
        public someMethod() {
        }
      }
      `,
    },
    {
      name: 'my_assembly',
      jsii: {
        ...DUMMY_JSII_CONFIG,
      },
      jsiiRosetta: {
        exampleDependencies: {
          'construct-hub-probe': '*',
          // These strictly speaking shouldn't need to be here, but guard against testing
          // with an old NPM version
          'aws-cdk-lib': '^2.75.0',
          'constructs': '^10.2.0',
        },
      },
    },
  );
  try {
    // WHEN
    const results = await extract.extractSnippets([otherAssembly.moduleDirectory], {
      includeCompilerDiagnostics: true,
      loose: false,
    });

    // THEN
    expect(results.diagnostics).toEqual([]);
  } finally {
    otherAssembly.cleanup();
  }
});

class MockTranslator extends RosettaTranslator {
  public constructor(opts: RosettaTranslatorOptions, translatorFn: jest.Mock) {
    super(opts);
    this.translateAll = translatorFn;
  }
}

function createAssemblyWithDirectories(rootDir?: string, outDir?: string) {
  return TestJsiiModule.fromSource(
    {
      'index.ts': `
      export class ClassA {
        /**
         * Some method
         *
         * @example
         * import * as ass from 'my_assembly';
         * new ass.ClassA.someMethod();
         */
        public someMethod() {
        }
      }
      `,
      'README.md': '',
    },
    {
      name: 'my_assembly',
      main: `${outDir}/index.js`,
      types: `${outDir}/index.d.ts`,
      jsii: {
        ...DUMMY_JSII_CONFIG,
        tsc: {
          outDir,
          rootDir,
        },
      },
    },
  );
}

function bogusTranslatedSnippet() {
  return TranslatedSnippet.fromTypeScript(
    typeScriptSnippetFromVisibleSource('console.log("hello");', testSnippetLocation('x.ts'), true),
    true,
  );
}

test('batch compilation handles variable name collisions', async () => {
  const collisionAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      /**
       * ClassA with example using 'params'
       *
       * @example
       * const params = { value: 'A' };
       * console.log(params);
       */
      export class ClassA {
        public methodA() {}
      }

      /**
       * ClassB with example also using 'params'
       *
       * @example
       * const params = { value: 'B' };
       * console.log(params);
       */
      export class ClassB {
        public methodB() {}
      }
      `,
    },
    {
      name: 'collision_test',
      jsii: DUMMY_JSII_CONFIG,
    },
  );

  try {
    const cacheToFile = path.join(collisionAssembly.moduleDirectory, 'collision.tabl.json');

    // Extract with batch size of 2 - should NOT have redeclaration errors
    const results = await extract.extractSnippets([collisionAssembly.moduleDirectory], {
      cacheToFile,
      batchSize: 2,
      includeCompilerDiagnostics: true,
      validateAssemblies: false,
    });

    // Should NOT have diagnostics about redeclaration
    const redeclarationErrors = results.diagnostics.filter(
      (d) => d.formattedMessage.includes('Cannot redeclare') && d.formattedMessage.includes('params'),
    );

    expect(redeclarationErrors.length).toBe(0);
  } finally {
    collisionAssembly.cleanup();
  }
});

test('batch compilation preserves line numbers in error messages', async () => {
  const lineNumberAssembly = TestJsiiModule.fromSource(
    {
      'index.ts': `
      /**
       * ClassA with intentional error
       *
       * @example
       * const x: number = 'not a number';
       */
      export class ClassA {
        public methodA() {}
      }
      `,
    },
    {
      name: 'line_number_test',
      jsii: DUMMY_JSII_CONFIG,
    },
  );

  try {
    const cacheToFile = path.join(lineNumberAssembly.moduleDirectory, 'line-numbers.tabl.json');

    const results = await extract.extractSnippets([lineNumberAssembly.moduleDirectory], {
      cacheToFile,
      batchSize: 2,
      includeCompilerDiagnostics: true,
      validateAssemblies: false,
      loose: true, // Don't throw on compilation errors
    });

    // Should have a type error on line 1 (the only line in the snippet)
    const typeErrors = results.diagnostics.filter((d) => d.formattedMessage.includes('not assignable'));

    expect(typeErrors.length).toBe(1);
    // Strip ANSI color codes before matching
    const plainMessage = typeErrors[0].formattedMessage.replace(/\x1b\[[0-9;]*m/g, '');
    expect(plainMessage).toContain('.ts:1:7 - error TS2322'); // Line 1, pos 7
  } finally {
    lineNumberAssembly.cleanup();
  }
});

test.each([{ loose: false }, { loose: true }])(
  'returns the examples that were translated without getting a translation (loose: $loose)',
  async ({ loose }) => {
    const example = (method: string) =>
      `\`\`\`ts\nimport { ClassA } from 'my_assembly';\nnew ClassA().${method}();\n\`\`\`\n`;
    const readme = (...methods: string[]) => ({ markdown: methods.map(example).join('\n') });
    const options = { ...defaultExtractOptions, includeCompilerDiagnostics: true, loose };

    // GIVEN - an example that was translated before
    assembly.assembly.readme = readme('someMethod');
    assembly.updateAssembly();
    expect((await extract.extractSnippets([assembly.moduleDirectory], options)).untranslated).toEqual([]);

    // WHEN - only one of the new examples gets a translation, and that one does not compile and is there twice
    assembly.assembly.readme = readme('someMethod', 'doesNotExist', 'doesNotExist', 'lost');
    assembly.updateAssembly();
    const result = await extract.extractSnippets([assembly.moduleDirectory], {
      ...options,
      translatorFactory: (o) => {
        const translator = new RosettaTranslator(o);
        const translateAll = translator.translateAll.bind(translator);
        translator.translateAll = async (snippets: TypeScriptSnippet[], opts?: any) =>
          translateAll(
            snippets.filter((s) => !s.visibleSource.includes('lost')),
            opts,
          );
        return translator;
      },
    });

    // THEN
    expect(result.diagnostics).toHaveLength(2);
    expect(result.untranslated.map((s) => s.visibleSource)).toEqual([expect.stringContaining('lost')]);
  },
);

describe('timing feature', () => {
  test('TIMING=1 returns timing data for printing at the end', async () => {
    const timingAssembly = TestJsiiModule.fromSource(
      {
        'index.ts': `
        /**
         * @example
         * const x = 1;
         */
        export class ClassA {}
        `,
      },
      {
        name: 'timing_test',
        jsii: DUMMY_JSII_CONFIG,
      },
    );

    try {
      const oldEnv = process.env.TIMING;
      process.env.TIMING = '1';

      const result = await extract.extractSnippets([timingAssembly.moduleDirectory], {
        includeCompilerDiagnostics: false,
        validateAssemblies: false,
        writeToImplicitTablets: false,
      });

      process.env.TIMING = oldEnv;

      expect(result.timings).toBeDefined();
      expect(result.timings).toHaveLength(1);
      expect(result.timings![0].name).toContain('timing_test');
    } finally {
      timingAssembly.cleanup();
    }
  });
});

function mutable<A>(x: A): { -readonly [P in keyof A]: A[P] } {
  return x;
}
