import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as spec from '@jsii/spec';
import { Volume } from 'memfs';

import { fakeAssembly } from './fake-assembly';
import { allTypeScriptSnippets } from '../../lib/jsii/assemblies';
import { SnippetParameters } from '../../lib/snippet';
import { TestJsiiModule, DUMMY_JSII_CONFIG } from '../testutil';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { patchFs } = require('fs-monkey');

jest.setTimeout(30_000);

test('Extract snippet from README', async () => {
  const snippets = Array.from(
    await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          readme: {
            markdown: ['Before the example.', '```ts', 'someExample();', '```', 'After the example.'].join('\n'),
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]),
  );

  expect(snippets[0].visibleSource).toEqual('someExample();');
});

test('Extract snippet from submodule READMEs', async () => {
  const snippets = Array.from(
    await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          submodules: {
            'my.submodule': {
              readme: {
                markdown: ['Before the example.', '```ts', 'someExample();', '```', 'After the example.'].join('\n'),
              },
            },
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]),
  );

  expect(snippets[0].visibleSource).toEqual('someExample();');
});

test('Extract snippet from type docstring', async () => {
  const snippets = Array.from(
    await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          types: {
            'asm.MyType': {
              kind: spec.TypeKind.Class,
              assembly: 'asm',
              fqn: 'asm.MyType',
              name: 'MyType',
              docs: {
                summary: 'My Type',
                remarks: ['Before the example.', '```ts', 'someExample();', '```', 'After the example.'].join('\n'),
              },
            },
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]),
  );

  expect(snippets[0].visibleSource).toEqual('someExample();');
});

test('Snippet can include fixture', async () => {
  const snippets = Array.from(
    await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          readme: {
            markdown: [
              'Before the example.',
              '```ts fixture=explicit',
              'someExample();',
              '```',
              'After the example.',
            ].join('\n'),
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]),
  );

  expect(snippets[0].visibleSource).toEqual('someExample();');
  expect(snippets[0].completeSource).toMatchInlineSnapshot(`
    "// This is a fixture

    // This is a wrapper so that \`import\` statements are invalid if included in
    // the code example that'll be inlined at the \`here\` marker.
    (function () {
      // Code snippet begins after !show marker below
    /// !show
    someExample();
    /// !hide
    // Code snippet ended before !hide marker above
    })()
    "
  `);
});

test('Use fixture from example', async () => {
  const snippets = Array.from(
    await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          types: {
            'asm.MyType': {
              kind: spec.TypeKind.Class,
              assembly: 'asm',
              fqn: 'asm.MyType',
              name: 'MyType',
              docs: {
                example: ['/// fixture=explicit', 'someExample();'].join('\n'),
              },
            },
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]),
  );

  expect(snippets[0].completeSource).toMatchInlineSnapshot(`
    "// This is a fixture

    // This is a wrapper so that \`import\` statements are invalid if included in
    // the code example that'll be inlined at the \`here\` marker.
    (function () {
      // Code snippet begins after !show marker below
    /// !show
    someExample();
    /// !hide
    // Code snippet ended before !hide marker above
    })()
    "
  `);
  expect(snippets[0].visibleSource).toEqual('someExample();');
});

test('Fixture allows use of import statements', async () => {
  const snippets = Array.from(
    await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          types: {
            'asm.MyType': {
              kind: spec.TypeKind.Class,
              assembly: 'asm',
              fqn: 'asm.MyType',
              name: 'MyType',
              docs: {
                example: ['/// fixture=explicit', 'import { exit } from "process";', 'someExample();', 'exit(0);'].join(
                  '\n',
                ),
              },
            },
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]),
  );

  expect(snippets[0].completeSource).toMatchInlineSnapshot(`
    "// Hoisted imports begin after !show marker below
    /// !show
    import { exit } from "process";
    /// !hide
    // Hoisted imports ended before !hide marker above
    // This is a fixture

    // This is a wrapper so that \`import\` statements are invalid if included in
    // the code example that'll be inlined at the \`here\` marker.
    (function () {
      // Code snippet begins after !show marker below
    /// !show

    someExample();
    exit(0);
    /// !hide
    // Code snippet ended before !hide marker above
    })()
    "
  `);
  expect(snippets[0].visibleSource).toEqual(
    ['import { exit } from "process";', 'someExample();', 'exit(0);'].join('\n'),
  );
});

test('Backwards compatibility with literate integ tests', async () => {
  const unpatch = patchFs(
    Volume.fromJSON({
      '/package/test/integ.example.lit.ts': '# Some literate source file',
    }),
  );

  try {
    const snippets = Array.from(
      await allTypeScriptSnippets([
        {
          assembly: fakeAssembly({
            readme: {
              markdown: [
                'Before the example.',
                '```ts lit=test/integ.example.lit.ts',
                'someExample();',
                '```',
                'After the example.',
              ].join('\n'),
            },
          }),
          directory: '/package',
        },
      ]),
    );

    expect(snippets[0].visibleSource).toEqual('someExample();');
    expect(snippets[0].completeSource).toEqual('# Some literate source file');
    expect(snippets[0]?.parameters?.[SnippetParameters.$COMPILATION_DIRECTORY]).toEqual(
      path.normalize('/package/test'),
    );
  } finally {
    unpatch();
  }
});

function spyOnFileReadError(fileName: string) {
  const fsModule = jest.requireActual<typeof import('node:fs')>('node:fs');
  const originalExistsSync = fsModule.existsSync;
  const originalReadFileSync = fsModule.readFileSync;
  const existsSyncSpy = jest
    .spyOn(fsModule, 'existsSync')
    .mockImplementation((candidate) => String(candidate) === fileName || originalExistsSync(candidate));
  const readFileSyncSpy = jest.spyOn(fsModule, 'readFileSync').mockImplementation(((...args: unknown[]) => {
    if (String(args[0]) === fileName) {
      throw new Error('EACCES: permission denied');
    }
    return (originalReadFileSync as (...a: unknown[]) => unknown)(...args);
  }) as unknown as typeof fsModule.readFileSync);

  return {
    readFileSyncSpy,
    restore: () => {
      existsSyncSpy.mockRestore();
      readFileSyncSpy.mockRestore();
    },
  };
}

test('loads each fixture only once for multiple snippets', async () => {
  const fixtureFile = path.join(__dirname, 'fixtures', 'rosetta', 'explicit.ts-fixture');
  const fsModule = jest.requireActual<typeof import('node:fs')>('node:fs');
  const existsSyncSpy = jest.spyOn(fsModule, 'existsSync');
  const readFileSyncSpy = jest.spyOn(fsModule, 'readFileSync');

  try {
    const snippets = await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          readme: {
            markdown: [
              '```ts fixture=explicit',
              'const one = 1;',
              '```',
              '```ts fixture=explicit',
              'const two = 2;',
              '```',
              '```ts fixture=explicit',
              'const three = 3;',
              '```',
            ].join('\n'),
          },
        }),
        directory: path.join(__dirname, 'fixtures'),
      },
    ]);

    expect(snippets).toHaveLength(3);
    const sources = snippets.map((snippet) => snippet.completeSource);
    expect(sources).toEqual([
      expect.stringContaining('const one = 1;'),
      expect.stringContaining('const two = 2;'),
      expect.stringContaining('const three = 3;'),
    ]);
    for (const source of sources) {
      expect(source).toContain('// This is a fixture');
    }
    expect(existsSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === fixtureFile)).toHaveLength(1);
    expect(readFileSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === fixtureFile)).toHaveLength(1);
  } finally {
    existsSyncSpy.mockRestore();
    readFileSyncSpy.mockRestore();
  }
});

test('caches missing fixture candidate lookups across snippets', async () => {
  const directory = path.join(__dirname, 'fixtures');
  const missingSubmoduleFixture = path.join(directory, 'rosetta', 'submodule', 'explicit.ts-fixture');
  const rootFixture = path.join(directory, 'rosetta', 'explicit.ts-fixture');
  const fsModule = jest.requireActual<typeof import('node:fs')>('node:fs');
  const existsSyncSpy = jest.spyOn(fsModule, 'existsSync');
  const readFileSyncSpy = jest.spyOn(fsModule, 'readFileSync');

  try {
    const snippets = await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          submodules: {
            'my.submodule': {
              readme: {
                markdown: [
                  '```ts fixture=explicit',
                  'const one = 1;',
                  '```',
                  '```ts fixture=explicit',
                  'const two = 2;',
                  '```',
                ].join('\n'),
              },
            },
          },
        }),
        directory,
      },
    ]);

    expect(snippets).toHaveLength(2);
    expect(snippets.map((snippet) => snippet.completeSource)).toEqual([
      expect.stringContaining('const one = 1;'),
      expect.stringContaining('const two = 2;'),
    ]);
    for (const snippet of snippets) {
      expect(snippet.completeSource).toContain('// This is a fixture');
    }
    expect(existsSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === missingSubmoduleFixture)).toHaveLength(
      1,
    );
    expect(existsSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === rootFixture)).toHaveLength(1);
    expect(readFileSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === rootFixture)).toHaveLength(1);
  } finally {
    existsSyncSpy.mockRestore();
    readFileSyncSpy.mockRestore();
  }
});

test('loads each literate source only once for multiple snippets', async () => {
  const literateFile = path.join('/package', 'test/integ.example.lit.ts');
  const unpatch = patchFs(
    Volume.fromJSON({
      '/package/test/integ.example.lit.ts': '# Some literate source file',
    }),
  );
  const fsModule = jest.requireActual<typeof import('node:fs')>('node:fs');
  const existsSyncSpy = jest.spyOn(fsModule, 'existsSync');
  const readFileSyncSpy = jest.spyOn(fsModule, 'readFileSync');

  try {
    const snippets = await allTypeScriptSnippets([
      {
        assembly: fakeAssembly({
          readme: {
            markdown: [
              '```ts lit=test/integ.example.lit.ts',
              'firstExample();',
              '```',
              '```ts lit=test/integ.example.lit.ts',
              'secondExample();',
              '```',
            ].join('\n'),
          },
        }),
        directory: '/package',
      },
    ]);

    expect(snippets).toHaveLength(2);
    expect(snippets.map((snippet) => snippet.completeSource)).toEqual([
      '# Some literate source file',
      '# Some literate source file',
    ]);
    expect(existsSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === literateFile)).toHaveLength(1);
    expect(readFileSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === literateFile)).toHaveLength(1);
  } finally {
    existsSyncSpy.mockRestore();
    readFileSyncSpy.mockRestore();
    unpatch();
  }
});

test('only ignores unreadable literate sources in loose mode', async () => {
  const directory = path.join(__dirname, 'fixtures');
  const literateFile = path.join(directory, 'test', 'unreadable.lit.ts');
  const errorSpy = spyOnFileReadError(literateFile);

  try {
    const assembly = fakeAssembly({
      readme: {
        markdown: ['```ts lit=test/unreadable.lit.ts', 'someExample();', '```'].join('\n'),
      },
    });

    const looseSnippets = await allTypeScriptSnippets([{ assembly, directory }], true);
    expect(looseSnippets).toHaveLength(1);
    expect(looseSnippets[0].completeSource).toEqual('someExample();');
    expect(looseSnippets[0].parameters?.[SnippetParameters.$COMPILATION_DIRECTORY]).toEqual(
      path.join(directory, 'test'),
    );

    await expect(allTypeScriptSnippets([{ assembly, directory }], false)).rejects.toThrow('EACCES: permission denied');
  } finally {
    errorSpy.restore();
  }
});

test('reports earlier fixture errors before reading later literate sources', async () => {
  const directory = path.join(__dirname, 'fixtures');
  const literateFile = path.join(directory, 'test', 'later.lit.ts');
  const errorSpy = spyOnFileReadError(literateFile);

  try {
    const assembly = fakeAssembly({
      readme: {
        markdown: [
          '```ts fixture=missing',
          'const first = 1;',
          '```',
          '```ts lit=test/later.lit.ts',
          'const second = 2;',
          '```',
        ].join('\n'),
      },
    });

    await expect(allTypeScriptSnippets([{ assembly, directory }], false)).rejects.toThrow(
      'Sample uses fixture missing, but not found',
    );
    expect(errorSpy.readFileSyncSpy.mock.calls.filter(([fileName]) => String(fileName) === literateFile)).toHaveLength(
      0,
    );
  } finally {
    errorSpy.restore();
  }
});

test('rosetta fixture from submodule is preferred if it exists', async () => {
  const jsiiModule = TestJsiiModule.fromSource(
    {
      'index.ts': 'export * as submodule from "./submodule"',
      'submodule.ts': `
        /**
         * @example new ClassA();
         */
        export class ClassA {
          public someMethod() {
          }
        }`,
    },
    {
      name: 'my_assembly',
      jsii: DUMMY_JSII_CONFIG,
    },
  );
  try {
    await fs.mkdir(path.join(jsiiModule.moduleDirectory, 'rosetta', 'submodule'), { recursive: true });
    await fs.writeFile(
      path.join(jsiiModule.moduleDirectory, 'rosetta', 'submodule', 'default.ts-fixture'),
      'pick me\n/// here',
    );
    await fs.writeFile(
      path.join(jsiiModule.moduleDirectory, 'rosetta', 'default.ts-fixture'),
      'dont pick me\n/// here',
    );

    const snippets = await allTypeScriptSnippets([
      { assembly: jsiiModule.assembly, directory: jsiiModule.moduleDirectory },
    ]);

    expect(snippets[0].completeSource).toMatch(/^pick me/);
  } finally {
    jsiiModule.cleanup();
  }
});
