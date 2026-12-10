import { describe, expect, it } from 'bun:test';
import { isPng } from './png.js';

const ONE_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('isPng', () => {
  it('accepts a real PNG', () => {
    expect(isPng(ONE_PIXEL)).toBe(true);
  });

  it('refuses text, an empty buffer and a truncated header', () => {
    expect(isPng(Buffer.from('not a picture'))).toBe(false);
    expect(isPng(Buffer.alloc(0))).toBe(false);
    expect(isPng(ONE_PIXEL.subarray(0, 12))).toBe(false);
  });
});
