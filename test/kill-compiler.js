/**
 * Preload script for the command line and its workers: kills the TypeScript process once, at the moment given by
 * KILL_COMPILER.
 *
 * - `create:N`: right before the Nth compilation is created
 * - `render:N`: after the Nth compilation is created, when its first example is rendered
 */
const { isMainThread } = require('node:worker_threads');

if (!isMainThread) {
  const childProcess = require('node:child_process');
  const { AstRenderer } = require('../lib/renderer');
  const { TypeScriptCompiler } = require('../lib/typescript/ts-compiler');

  const target = process.env.KILL_COMPILER;
  let compiler;
  let compilations = 0;
  let killed = false;

  const spawn = childProcess.spawn;
  childProcess.spawn = (...args) => (compiler = spawn(...args));

  const killIfAt = (moment) => {
    if (!killed && target === `${moment}:${compilations}`) {
      killed = true;
      compiler.kill('SIGKILL');
    }
  };

  const compile = TypeScriptCompiler.prototype.compileBatchInMemory;
  TypeScriptCompiler.prototype.compileBatchInMemory = function (...args) {
    compilations += 1;
    killIfAt('create');
    return compile.apply(this, args);
  };

  const convert = AstRenderer.prototype.convert;
  AstRenderer.prototype.convert = function (...args) {
    killIfAt('render');
    return convert.apply(this, args);
  };
}
