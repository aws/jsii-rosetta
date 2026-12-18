/**
 * A Jest transform that turns the ES modules of the TypeScript 7 package (`@typescript/native`) into CommonJS.
 *
 * Jest cannot `require()` ES modules before Node 24.9, and rosetta's compiled code does exactly that. The package
 * uses `import.meta.url` to find its own location, which is replaced by the file URL of the module. It checks for
 * `import.meta.resolve` only as a fallback for Yarn Plug'n'Play, so that is replaced by `undefined`.
 */
const ts = require('typescript');

module.exports = {
  process(source, filename) {
    const cjsSource = source
      .replaceAll('import.meta.url', 'require("node:url").pathToFileURL(__filename).href')
      .replaceAll('import.meta.resolve', 'undefined');
    const { outputText } = ts.transpileModule(cjsSource, {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    return { code: outputText };
  },
};
