import { describe, expect, it } from 'bun:test';
import { parsePorcelain, unexpectedChanges } from './source.js';

describe('parsePorcelain', () => {
  it('reads modified, untracked and renamed entries', () => {
    expect(parsePorcelain(' M styles.css\n?? evil.txt\nR  old.html -> new.html\n')).toEqual([
      { status: 'M', path: 'styles.css' },
      { status: '??', path: 'evil.txt' },
      { status: 'R', path: 'new.html' },
    ]);
  });

  it('reports anything outside the allow list', () => {
    const status = ' M styles.css\n M index.html\n?? evil.txt\n';
    expect(unexpectedChanges(status, ['styles.css'])).toEqual([
      { status: 'M', path: 'index.html' },
      { status: '??', path: 'evil.txt' },
    ]);
    expect(unexpectedChanges(' M styles.css\n', ['styles.css'])).toEqual([]);
  });
});
