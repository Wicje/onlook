import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { resolveRequestedFile } from './preview.js';

describe('resolveRequestedFile', () => {
  const root = mkdtempSync(join(tmpdir(), 'preview-root-'));
  writeFileSync(join(root, 'index.html'), 'home');

  it('serves the root and files below it', () => {
    expect(resolveRequestedFile(root, undefined)).toBe(join(root, 'index.html'));
    expect(resolveRequestedFile(root, '/')).toBe(join(root, 'index.html'));
    expect(resolveRequestedFile(root, '/index.html?v=1')).toBe(join(root, 'index.html'));
    expect(resolveRequestedFile(root, '/nested/not-yet.txt')).toBe(join(root, 'nested', 'not-yet.txt'));
  });

  it('refuses traversal, encoded traversal, absolute paths and NUL', () => {
    for (const url of ['/../outside.txt', '/%2e%2e/outside.txt', '/nested/../../outside.txt', '/C:/Windows/win.ini', '/index.html%00.png', '/%E0%A4%A']) {
      expect(resolveRequestedFile(root, url)).toBeUndefined();
    }
  });
});
