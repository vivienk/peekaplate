// Readable case for menu text printed in capital letters ("MAIN DISHES" -> "Main Dishes").
// Only text with no lowercase letter changes. If case mapping changes the length
// ("ẞ" -> "SS"), the printed text is kept so a label that fit its limit still fits. Mirrors processing/src/peekaplate_processing/
// text_case.py; both share the vectors in processing/tests/fixtures/all-caps-text.json.

const KEEP_UPPER = new Set([
  'BBQ',
  'BLT',
  'NY',
  'NYC',
  'USA',
  'UK',
  'XL',
  'XXL',
  'XO',
  'IPA',
  'GF',
  'DF',
  'VG',
  'VE',
  'V',
]);
const MINOR_WORDS = new Set([
  'a',
  'an',
  'and',
  'or',
  'of',
  'the',
  'with',
  'in',
  'on',
  'to',
  'for',
  'de',
  'du',
  'la',
  'le',
  'al',
  'au',
  'aux',
  'en',
  'et',
  'y',
]);

const isLower = (char: string) => char !== char.toUpperCase() && char === char.toLowerCase();
const isUpper = (char: string) => char !== char.toLowerCase() && char === char.toUpperCase();
const isLetter = (char: string) => char.toLowerCase() !== char.toUpperCase();

function capitalize(part: string): string {
  const chars = Array.from(part);
  const index = chars.findIndex(isLetter);
  if (index < 0) return part;
  chars[index] = chars[index]!.toUpperCase();
  return chars.join('');
}

function word(token: string, first: boolean): string {
  const core = token.replace(/^[()[\]{}.,:;!?"']+|[()[\]{}.,:;!?"']+$/g, '');
  if (KEEP_UPPER.has(core) || /\p{Nd}/u.test(token)) return token;
  const lower = token.toLowerCase();
  if (!first && MINOR_WORDS.has(core.toLowerCase())) return lower;
  return lower.split('-').map(capitalize).join('-');
}

export function tidyAllCaps<T extends string | null | undefined>(text: T): T {
  if (text == null) return text;
  const chars = Array.from(text);
  if (chars.some(isLower) || chars.filter(isUpper).length < 2) return text;
  let first = true;
  const tidy = text.replace(/\S+/g, (token) => {
    const out = word(token, first);
    first = false;
    return out;
  });
  return (Array.from(tidy).length === chars.length ? tidy : text) as T;
}
