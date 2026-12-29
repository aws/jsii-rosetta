import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

import { LanguageTablet, DEFAULT_TABLET_NAME } from '../../lib';
import { DUMMY_JSII_CONFIG, TestJsiiModule } from '../testutil';

// Every test runs the command line at least once
jest.setTimeout(120_000);

const PACKAGE_ROOT = path.join(__dirname, '..', '..');

let assembly: TestJsiiModule | undefined;
afterEach(() => {
  assembly?.cleanup();
  assembly = undefined;
});

/**
 * An assembly with these examples in its README, in this order
 */
function assemblyWithExamples(examples: string[]): TestJsiiModule {
  assembly = TestJsiiModule.fromSource(
    {
      'index.ts': 'export class ClassA { public someMethod() {} }',
      'README.md': examples.map((example) => `\`\`\`ts\n${example}\n\`\`\`\n`).join('\n'),
    },
    { name: 'my_assembly', jsii: DUMMY_JSII_CONFIG },
  );
  return assembly;
}

/**
 * Run the command line with one worker, so that the examples are translated in order
 *
 * `kill` is the moment to kill the compiler process at, see `kill-compiler.js`.
 */
function rosetta(args: string[], kill?: string) {
  const preload = kill ? ['--require', path.join(PACKAGE_ROOT, 'test', 'kill-compiler.js')] : [];
  const result = spawnSync(process.execPath, [...preload, path.join(PACKAGE_ROOT, 'bin', 'jsii-rosetta'), ...args], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      JSII_ROSETTA_MAX_WORKER_COUNT: '1',
      JSII_SILENCE_SUPPORT_WARNING: '1',
      ...(kill ? { KILL_COMPILER: kill } : {}),
    },
  });
  return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The error that is printed for the one batch or example that failed */
function causeOf({ stderr }: { stderr: string }, what: 'batch' | 'snippet') {
  const [, ...causes] = stderr.split(`error translating ${what}: `);
  expect(causes).toHaveLength(1);
  return causes[0];
}

async function translatedExamples(tabletFile: string) {
  const tablet = await LanguageTablet.fromFile(tabletFile);
  // The same example can be in there for more than one location
  return Array.from(new Set(tablet.translatedSnippets.map((snippet) => snippet.originalSource.source))).sort();
}

function compilingExample(i: number) {
  return `import { ClassA } from 'my_assembly';\nnew ClassA().someMethod(); // example ${i}`;
}

/** An example with 20 compiler errors */
function failingExample(i: number) {
  return Array.from({ length: 20 }, (_, n) => `const x${n}: string = ${i};`).join('\n');
}

describe('when the compiler dies', () => {
  // The first batch has more errors than are printed
  const examples = [1, 2, 3].map(failingExample).concat([4, 5, 6, 7, 8, 9].map(compilingExample));
  const batches = ['--batch', '3'];

  test.each([{ flags: [] }, { flags: ['--infuse'] }, { flags: ['--fail'] }, { flags: ['--strict'] }])(
    'before it compiles a batch, extract $flags fails and loses only that batch',
    async ({ flags }) => {
      const { moduleDirectory } = assemblyWithExamples(examples);
      const cacheFile = path.join(moduleDirectory, 'cache.tabl.json');

      const result = rosetta(['extract', moduleDirectory, ...batches, '--cache-to', cacheFile, ...flags], 'create:2');

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('more diagnostics not shown');
      expect(result.stderr).toContain('3 examples have no translation');
      expect(causeOf(result, 'batch')).toContain('createSnapshot');
      const translated = examples.filter((_, i) => i < 3 || i >= 6).sort();
      expect(await translatedExamples(path.join(moduleDirectory, DEFAULT_TABLET_NAME))).toEqual(translated);
      expect(await translatedExamples(cacheFile)).toEqual(translated);
    },
  );

  test('while it translates a batch, extract fails and loses only that batch', async () => {
    const { moduleDirectory } = assemblyWithExamples(examples);

    const result = rosetta(['extract', moduleDirectory, ...batches], 'render:2');

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('more diagnostics not shown');
    expect(result.stderr).toContain('3 examples have no translation');
    // The cause is what the rendering failed with, not the failure to release the compilation after that
    expect(causeOf(result, 'batch')).toContain('getSymbolAtLocation');
    expect(await translatedExamples(path.join(moduleDirectory, DEFAULT_TABLET_NAME))).toEqual(
      examples.filter((_, i) => i < 3 || i >= 6).sort(),
    );
  });

  test('while it checks an example, extract does not store the example as compiling', async () => {
    const { moduleDirectory } = assemblyWithExamples(['return 5;']);
    const tabletFile = path.join(moduleDirectory, DEFAULT_TABLET_NAME);

    const result = rosetta(['extract', moduleDirectory, '--strict'], 'check:1');

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('1 example has no translation');
    expect(causeOf(result, 'snippet')).toContain('getSemanticDiagnostics');
    expect(await translatedExamples(tabletFile)).toEqual([]);

    // The next run finds the error in the example
    const nextResult = rosetta(['extract', moduleDirectory, '--strict']);

    expect(nextResult.exitCode).toBe(1);
    expect(nextResult.stderr).toContain('TS1108');
    expect(nextResult.stderr).not.toContain('no translation');
    const { translatedSnippets } = await LanguageTablet.fromFile(tabletFile);
    expect(translatedSnippets.map((snippet) => snippet.snippet.didCompile)).toEqual([false]);
  });

  test('while it checks a batch, extract fails and loses only that batch', async () => {
    const others = [1, 2, 5, 6].map(compilingExample);
    const { moduleDirectory } = assemblyWithExamples([
      others[0],
      others[1],
      'return 3;',
      'return 4;',
      others[2],
      others[3],
    ]);

    const result = rosetta(['extract', moduleDirectory, '--batch', '2'], 'check:2');

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('2 examples have no translation');
    expect(causeOf(result, 'batch')).toContain('getSemanticDiagnostics');
    expect(await translatedExamples(path.join(moduleDirectory, DEFAULT_TABLET_NAME))).toEqual(others);
  });

  test('while it translates an example without --batch, extract fails and loses only that example', async () => {
    const { moduleDirectory } = assemblyWithExamples(examples);

    const result = rosetta(['extract', moduleDirectory], 'render:5');

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('more diagnostics not shown');
    expect(result.stderr).toContain('1 example has no translation');
    expect(causeOf(result, 'snippet')).toContain('getSymbolAtLocation');
    expect(await translatedExamples(path.join(moduleDirectory, DEFAULT_TABLET_NAME))).toEqual(
      examples.filter((_, i) => i !== 4).sort(),
    );
  });
});

test.each([{ flags: [] }, { flags: ['--batch', '2'] }])(
  'extract $flags succeeds when an example does not compile and another one is repeated',
  async ({ flags }) => {
    const { moduleDirectory } = assemblyWithExamples([failingExample(1), compilingExample(2), compilingExample(2)]);

    const result = rosetta(['extract', moduleDirectory, ...flags]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('20 diagnostics encountered');
    expect(result.stderr).not.toContain('no translation');
    expect(await translatedExamples(path.join(moduleDirectory, DEFAULT_TABLET_NAME))).toEqual(
      [failingExample(1), compilingExample(2)].sort(),
    );
  },
);

test('coverage counts the examples without a translation', async () => {
  const { moduleDirectory } = assemblyWithExamples([
    failingExample(1),
    compilingExample(2),
    compilingExample(2),
    compilingExample(3),
  ]);
  expect(rosetta(['extract', moduleDirectory]).exitCode).toBe(0);
  expect(rosetta(['coverage', moduleDirectory])).toMatchObject({
    exitCode: 0,
    stdout: expect.stringMatching(/^- 0 snippets untranslated\.$/m),
  });

  const tabletFile = path.join(moduleDirectory, DEFAULT_TABLET_NAME);
  const incomplete = new LanguageTablet();
  incomplete.addSnippets(
    ...(await LanguageTablet.fromFile(tabletFile)).translatedSnippets.filter(
      (snippet) => snippet.originalSource.source !== compilingExample(3),
    ),
  );
  await incomplete.save(tabletFile);

  expect(rosetta(['coverage', moduleDirectory])).toMatchObject({
    exitCode: 0,
    stdout: expect.stringMatching(/^- 1 snippets untranslated\.$/m),
  });
});
