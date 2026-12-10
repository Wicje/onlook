import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** Real path when it exists, else the real parent plus the name, else the absolute spelling. */
function realOrResolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    try {
      return join(realpathSync.native(dirname(path)), basename(path));
    } catch {
      return resolve(path);
    }
  }
}

function foldPath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

/**
 * Whether `candidate` is `root` or below it, after resolving links and `..`. Windows compares
 * case-insensitively, as its filesystem does. A sibling such as `root-other` is outside.
 */
export function isWithin(root: string, candidate: string): boolean {
  const from = foldPath(realOrResolved(root));
  const to = foldPath(realOrResolved(candidate));
  const part = relative(from, to);
  return part === '' || (!part.startsWith('..') && !isAbsolute(part));
}

/** The same file after resolving links and `..`, not merely two paths with one name. */
export function samePath(left: string, right: string): boolean {
  return foldPath(realOrResolved(left)) === foldPath(realOrResolved(right));
}
