import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

const PACKAGE_ROOT = path.join(__dirname, '..');

test.each([
  { option: '--directory', unknownArgument: 'directory' },
  { option: '-d', unknownArgument: 'd' },
])('extract rejects the removed $option option', ({ option, unknownArgument }) => {
  const result = spawnSync(
    process.execPath,
    [path.join(PACKAGE_ROOT, 'bin', 'jsii-rosetta'), 'extract', option, 'some/dir'],
    {
      encoding: 'utf-8',
      env: {
        ...process.env,
        JSII_SILENCE_SUPPORT_WARNING: '1',
      },
    },
  );

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Unknown argument: ${unknownArgument}`);
});
