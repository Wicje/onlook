import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { isWithin, samePath } from './paths.js';

describe('isWithin', () => {
  const root = mkdtempSync(join(tmpdir(), 'within-root-'));
  writeFileSync(join(root, 'inside.txt'), 'in');
  const sibling = `${root}-other`;
  const outside = mkdtempSync(join(tmpdir(), 'within-outside-'));
  writeFileSync(join(outside, 'outside.txt'), 'out');

  it('accepts the root and its children', () => {
    expect(isWithin(root, root)).toBe(true);
    expect(isWithin(root, join(root, 'inside.txt'))).toBe(true);
    expect(isWithin(root, join(root, 'not-yet-created.txt'))).toBe(true);
  });

  it('refuses a sibling whose name only starts with the root', () => {
    expect(isWithin(root, join(sibling, 'inside.txt'))).toBe(false);
  });

  it('refuses traversal and another tree', () => {
    expect(isWithin(root, join(root, '..', 'elsewhere.txt'))).toBe(false);
    expect(isWithin(root, join(outside, 'outside.txt'))).toBe(false);
  });

  it('follows a link rather than trusting its spelling', () => {
    const link = join(root, 'link-out');
    try {
      symlinkSync(outside, link, 'dir');
    } catch {
      // Creating links needs a privilege this Windows account may not have.
      return;
    }
    expect(isWithin(root, join(link, 'outside.txt'))).toBe(false);
  });

  it('matches Windows case-insensitively', () => {
    if (process.platform !== 'win32') return;
    expect(isWithin(root, join(root.toUpperCase(), 'inside.txt'))).toBe(true);
    expect(samePath(join(root, 'inside.txt'), join(root.toUpperCase(), 'INSIDE.TXT'))).toBe(true);
  });

  it('samePath is not a prefix or name match', () => {
    expect(samePath(join(root, 'inside.txt'), join(root, 'other.txt'))).toBe(false);
    expect(samePath(root, join(root, 'inside.txt'))).toBe(false);
    expect(samePath(join(root, 'inside.txt'), join(root, 'inside.txt'))).toBe(true);
  });
});
