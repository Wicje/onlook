import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { isWindows } from '../../env/platform.js';
import { resetUserEnvForTests } from '../../env/shell-env.js';
import { opencodeBin } from './index.js';

const roots: string[] = [];
const savedPath = process.env['PATH'];
const savedSwitch = process.env['STUDIO_OPENCODE_BIN'];

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'opencode-bin-'));
  roots.push(root);
  mkdirSync(join(root, 'project'));
  return root;
}

afterEach(() => {
  resetUserEnvForTests();
  if (savedPath === undefined) delete process.env['PATH'];
  else process.env['PATH'] = savedPath;
  if (savedSwitch === undefined) delete process.env['STUDIO_OPENCODE_BIN'];
  else process.env['STUDIO_OPENCODE_BIN'] = savedSwitch;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('opencodeBin', () => {
  it('finds opencode on the user PATH without a which command', async () => {
    const root = scratchRoot();
    const bin = join(root, isWindows() ? 'opencode.cmd' : 'opencode');
    writeFileSync(bin, '');
    if (!isWindows()) chmodSync(bin, 0o755);
    // The captured login-shell env on POSIX; the inherited one on Windows, where there is no shell.
    resetUserEnvForTests(async () => ({ PATH: root }));
    process.env['PATH'] = root;

    const resolved = await opencodeBin(join(root, 'project'));

    expect(resolved?.bin).toBe(bin);
    expect(resolved?.env['PATH']).toBe(root);
  });

  it('honors the explicit switch before searching', async () => {
    const root = scratchRoot();
    resetUserEnvForTests(async () => ({ PATH: root }));
    process.env['PATH'] = root;
    process.env['STUDIO_OPENCODE_BIN'] = 'C:\\custom\\opencode.exe';

    expect((await opencodeBin(join(root, 'project')))?.bin).toBe('C:\\custom\\opencode.exe');
  });

  it('answers nothing when opencode is not on the PATH', async () => {
    const root = scratchRoot();
    resetUserEnvForTests(async () => ({ PATH: root }));
    process.env['PATH'] = root;
    delete process.env['STUDIO_OPENCODE_BIN'];

    expect(await opencodeBin(join(root, 'project'))).toBeUndefined();
  });
});
