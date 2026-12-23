import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { tidyAllCaps } from './text-case';

const { cases } = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../processing/tests/fixtures/all-caps-text.json', import.meta.url),
    ),
    'utf8',
  ),
) as { cases: [string, string][] };

describe('tidyAllCaps', () => {
  it.each(cases)('%j becomes %j (shared with processing)', (raw, expected) => {
    expect(tidyAllCaps(raw)).toBe(expected);
  });
  it('keeps null', () => {
    expect(tidyAllCaps(null)).toBeNull();
  });
});
