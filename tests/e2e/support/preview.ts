import { resolve } from 'node:path';
import { isWithin } from './paths.js';

/**
 * The file a preview request names, or `undefined` when it would leave the root. The URL is
 * decoded once, a NUL is refused, and the result is checked after resolution so `..`,
 * encoded traversal, an absolute drive path or a link cannot escape.
 */
export function resolveRequestedFile(root: string, requestUrl: string | undefined): string | undefined {
  const raw = (requestUrl ?? '/').split('?')[0] ?? '/';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const name = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (name === '') return undefined;
  const candidate = resolve(root, name);
  return isWithin(root, candidate) ? candidate : undefined;
}
