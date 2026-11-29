export type ExtractedSegment = {
  segment_id: string;
  text: string;
  page_number?: number | undefined;
  method: 'html' | 'text' | 'pdf_native' | 'ocr' | 'ocr_space_engine3';
  is_menu_scope?: boolean | undefined;
  metadata?: Record<string, unknown> | undefined;
  provenance?:
    | {
        source_sha256?: string | undefined;
        original_url?: string | undefined;
        final_url?: string | undefined;
        retrieved_at?: string | undefined;
      }
    | undefined;
};

export type ParseSourceResult = {
  segments: ExtractedSegment[];
  discoveredLinks: string[];
  hasStructuredMenu: boolean;
  warnings: string[];
};

/**
 * Parses raw HTML into clean text segments while preserving segment offsets,
 * extracting potential menu links, and identifying schema.org structured menu items.
 */
export function parseHtmlSource(
  htmlContent: string,
  sourceId: string,
  baseUrl?: string,
): ParseSourceResult {
  const warnings: string[] = [];
  const discoveredLinks: string[] = [];
  let hasStructuredMenu = false;
  const structuredMenuSegments: ExtractedSegment[] = [];
  const seenStructuredItems = new Set<string>();

  // 1. Extract JSON-LD scripts before stripping tags
  const jsonLdRegex =
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = jsonLdRegex.exec(htmlContent)) !== null) {
    const rawJson = match[1];
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      if (hasMenuItemEntity(parsed)) {
        hasStructuredMenu = true;
        // Emit only source-grounded MenuItem fields. Detecting JSON-LD alone
        // formerly dropped the dish facts when script tags were stripped.
        for (const item of extractStructuredMenuItems(parsed)) {
          const key = JSON.stringify(item);
          if (seenStructuredItems.has(key)) continue;
          seenStructuredItems.add(key);
          const fields = [item.name, item.description, item.price_text].filter(Boolean);
          structuredMenuSegments.push({
            segment_id: `${sourceId}#jsonld-${structuredMenuSegments.length + 1}`,
            text: fields.join(' — '),
            method: 'html',
            is_menu_scope: true,
            metadata: {
              schema_type: 'MenuItem',
              name: item.name,
              ...(item.description ? { description: item.description } : {}),
              ...(item.price_text ? { price_text: item.price_text } : {}),
              ...(item.price_currency ? { price_currency: item.price_currency } : {}),
            },
          });
        }
      }
    } catch {
      // Ignore invalid JSON-LD scripts
    }
  }

  // 2. Discover potential menu links
  const anchorRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((match = anchorRegex.exec(htmlContent)) !== null) {
    const rawHref = match[1];
    const rawLinkText = match[2];
    if (!rawHref || !rawLinkText) continue;
    const href = rawHref.trim();
    const linkText = rawLinkText.toLowerCase();
    if (
      (href.toLowerCase().includes('menu') ||
        linkText.includes('menu') ||
        /\.(pdf|png|jpg|jpeg|webp)$/i.test(href)) &&
      !href.startsWith('#') &&
      !href.startsWith('javascript:')
    ) {
      try {
        const resolved = baseUrl ? new URL(href, baseUrl).toString() : href;
        if (!discoveredLinks.includes(resolved) && discoveredLinks.length < 5) {
          discoveredLinks.push(resolved);
        }
      } catch {
        // Skip invalid URL strings
      }
    }
  }

  // 3. Remove non-content elements (<script>, <style>, <nav>, <footer>, <header>, etc.)
  let cleaned = htmlContent
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, '')
    .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, '')
    .replace(/<[^>]*aria-hidden=["']true["'][^>]*>[\s\S]*?<\/[^>]+>/gi, '')
    .replace(
      /<[^>]*style=["'][^"']*(?:display:\s*none|visibility:\s*hidden)[^"']*["'][^>]*>[\s\S]*?<\/[^>]+>/gi,
      '',
    );

  // Convert block element endings to newlines
  cleaned = cleaned
    .replace(/<\/(p|div|section|article|li|tr|h1|h2|h3|h4|h5|h6)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');

  // Strip remaining HTML tags
  cleaned = cleaned.replace(/<[^>]+>/g, ' ');

  // Decode standard HTML entities
  cleaned = decodeHtmlEntities(cleaned);

  // 4. Split into segments by paragraph breaks
  const rawSections = cleaned
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const segments: ExtractedSegment[] = [];
  let segIndex = 1;

  for (const section of rawSections) {
    // Avoid returning tiny navigation boilerplate
    if (section.length < 5) continue;

    // Check if section appears to be in a menu scope
    const isMenuScope = /menu|appetizer|entree|main|dessert|beverage|dish|price|\$\s*\d+/i.test(
      section,
    );

    segments.push({
      segment_id: `${sourceId}#seg-${segIndex++}`,
      text: section,
      method: 'html',
      is_menu_scope: isMenuScope,
    });
  }

  if (segments.length === 0 && cleaned.trim().length > 0) {
    segments.push({
      segment_id: `${sourceId}#seg-1`,
      text: cleaned.trim(),
      method: 'html',
    });
  }

  return {
    segments: [...structuredMenuSegments, ...segments],
    discoveredLinks,
    hasStructuredMenu,
    warnings,
  };
}

/**
 * Parses plain text or pre-extracted OCR text into segments.
 */
export function parsePlainTextSource(
  text: string,
  sourceId: string,
  method: 'text' | 'pdf_native' | 'ocr' = 'text',
): ParseSourceResult {
  const sections = text
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const segments: ExtractedSegment[] = [];
  let segIndex = 1;

  for (const sec of sections) {
    segments.push({
      segment_id: `${sourceId}#seg-${segIndex++}`,
      text: sec,
      method,
    });
  }

  if (segments.length === 0 && text.trim().length > 0) {
    segments.push({
      segment_id: `${sourceId}#seg-1`,
      text: text.trim(),
      method,
    });
  }

  return {
    segments,
    discoveredLinks: [],
    hasStructuredMenu: false,
    warnings: [],
  };
}

type StructuredMenuItem = {
  name: string;
  description?: string;
  price_text?: string;
  price_currency?: string;
};

/**
 * Traverse Schema.org Menu / MenuSection / MenuItem / @graph trees. Only
 * MenuItem nodes with a source-provided name can become evidence. Do not
 * infer currency or invent item names from generic Product/Restaurant nodes.
 */
export function extractStructuredMenuItems(root: unknown): StructuredMenuItem[] {
  const items: StructuredMenuItem[] = [];
  const seen = new Set<unknown>();
  function walk(value: unknown, depth: number): void {
    if (depth > 16 || items.length >= 150 || !value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const child of value) walk(child, depth + 1);
      return;
    }
    const obj = value as Record<string, unknown>;
    const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
    if (types.includes('MenuItem')) {
      const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 200) : '';
      if (name) {
        const description =
          typeof obj.description === 'string' ? obj.description.trim().slice(0, 2000) : '';
        const offer = Array.isArray(obj.offers)
          ? obj.offers.length === 1
            ? obj.offers[0]
            : undefined
          : obj.offers;
        const offerObject =
          offer && typeof offer === 'object' ? (offer as Record<string, unknown>) : undefined;
        const rawPrice = offerObject?.price;
        const price =
          typeof rawPrice === 'string' || typeof rawPrice === 'number'
            ? String(rawPrice).trim()
            : '';
        const currency = offerObject?.priceCurrency;
        const validPrice = /^\d{1,7}(?:\.\d{1,2})?$/.test(price);
        const validCurrency = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency);
        items.push({
          name,
          ...(description ? { description } : {}),
          ...(validPrice ? { price_text: price } : {}),
          ...(validCurrency ? { price_currency: currency } : {}),
        });
      }
    }
    for (const child of Object.values(obj)) walk(child, depth + 1);
  }
  walk(root, 0);
  return items;
}

function hasMenuItemEntity(value: unknown, depth = 0): boolean {
  if (depth > 15 || !value) return false;
  if (typeof value === 'object') {
    if (Array.isArray(value)) {
      return value.some((item) => hasMenuItemEntity(item, depth + 1));
    }
    const obj = value as Record<string, unknown>;
    const type = obj['@type'];
    if (
      type === 'MenuItem' ||
      (Array.isArray(type) && type.includes('MenuItem')) ||
      type === 'Menu'
    ) {
      return true;
    }
    return Object.values(obj).some((v) => hasMenuItemEntity(v, depth + 1));
  }
  return false;
}

export function decodeCodePoint(cp: number): string {
  if (!Number.isSafeInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '\uFFFD';
  }
  return String.fromCodePoint(cp);
}

export type DiscoveredMenuAssets = {
  fileUrls: string[];
  pageUrls: string[];
};

const SUPPORTED_FILE_EXT = /\.(pdf|png|jpe?g)$/i;
const SUPPORTED_IMAGE_EXT = /\.(png|jpe?g)$/i;
const NON_HTML_EXT = /\.(pdf|png|jpe?g|webp|svg|gif|ico|css|js|json|xml|zip)$/i;
const NON_MENU_IMAGE_NAME = /(?:^|[-_./])(logo|icon|favicon|sprite|avatar|badge)(?:[-_./]|$)/i;
const NON_MENU_PAGE_HINT =
  /\b(catering|gift|merch|career|privacy|terms|login|signin|cart|checkout)\b/i;

function resolveHttpUrl(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    /^(?:javascript|mailto|tel|data|blob):/i.test(trimmed)
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function readHtmlAttr(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(
    attrs,
  );
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

/**
 * Discovers candidate menu PDF/image URLs and bounded same-origin menu subpage
 * links from fetched HTML, ignoring inline script/style template blocks.
 */
export function discoverMenuAssets(htmlContent: string, baseUrl: string): DiscoveredMenuAssets {
  const fileUrls: string[] = [];
  const pageUrls: string[] = [];
  const pushFile = (url: string) => {
    if (!fileUrls.includes(url) && fileUrls.length < 30) fileUrls.push(url);
  };
  const pushPage = (url: string) => {
    if (!pageUrls.includes(url) && pageUrls.length < 10) pageUrls.push(url);
  };

  let baseOrigin = '';
  let normalizedBase = '';
  try {
    const parsedBase = new URL(baseUrl);
    baseOrigin = parsedBase.origin;
    parsedBase.hash = '';
    normalizedBase = parsedBase.toString().replace(/\/+$/, '');
  } catch {
    return { fileUrls, pageUrls };
  }

  // Strip script/style blocks so JS template strings (e.g. `<img src="${...}">`)
  // are never mistaken for real DOM menu resources.
  const markup = htmlContent
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const anchorRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(markup)) !== null) {
    const resolved = resolveHttpUrl(match[1] ?? '', baseUrl);
    if (!resolved) continue;
    const parsed = new URL(resolved);
    if (SUPPORTED_FILE_EXT.test(parsed.pathname)) {
      pushFile(resolved);
      continue;
    }
    const linkText = (match[2] ?? '').replace(/<[^>]+>/g, ' ').trim();
    const combined = `${parsed.pathname} ${linkText}`;
    if (
      parsed.origin === baseOrigin &&
      !NON_HTML_EXT.test(parsed.pathname) &&
      /\bmenu\b/i.test(combined) &&
      !NON_MENU_PAGE_HINT.test(combined) &&
      resolved.replace(/\/+$/, '') !== normalizedBase
    ) {
      pushPage(resolved);
    }
  }

  const embedRegex = /<(?:iframe|embed)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  while ((match = embedRegex.exec(markup)) !== null) {
    const resolved = resolveHttpUrl(match[1] ?? '', baseUrl);
    if (resolved && SUPPORTED_FILE_EXT.test(new URL(resolved).pathname)) {
      pushFile(resolved);
    }
  }

  const objectRegex = /<object\b[^>]*\bdata=["']([^"']+)["'][^>]*>/gi;
  while ((match = objectRegex.exec(markup)) !== null) {
    const resolved = resolveHttpUrl(match[1] ?? '', baseUrl);
    if (resolved && SUPPORTED_FILE_EXT.test(new URL(resolved).pathname)) {
      pushFile(resolved);
    }
  }

  const imgRegex = /<(?:img|source)\b([^>]*)>/gi;
  while ((match = imgRegex.exec(markup)) !== null) {
    const attrs = match[1] ?? '';
    const srcsetFirst = readHtmlAttr(attrs, 'srcset').split(',')[0]?.trim().split(/\s+/)[0] ?? '';
    const rawSrc =
      readHtmlAttr(attrs, 'src') ||
      readHtmlAttr(attrs, 'data-src') ||
      readHtmlAttr(attrs, 'data-lazy-src') ||
      srcsetFirst;
    const resolved = resolveHttpUrl(rawSrc, baseUrl);
    if (!resolved) continue;
    const pathname = new URL(resolved).pathname;
    if (!SUPPORTED_IMAGE_EXT.test(pathname)) continue;
    const filename = pathname.split('/').pop() ?? '';
    if (NON_MENU_IMAGE_NAME.test(filename)) continue;
    const hintText = [
      filename,
      readHtmlAttr(attrs, 'alt'),
      readHtmlAttr(attrs, 'title'),
      readHtmlAttr(attrs, 'id'),
      readHtmlAttr(attrs, 'class'),
    ].join(' ');
    if (/\bmenu\b/i.test(hintText) || /menu/i.test(filename)) {
      pushFile(resolved);
    }
  }

  return { fileUrls, pageUrls };
}

export type EmbeddedMenuItem = {
  name: string;
  description?: string | undefined;
  price_text?: string | undefined;
  price_currency?: string | undefined;
};

const MAX_EMBEDDED_SLICE_CHARS = 65_536;
const MAX_LITERAL_DEPTH = 8;
const MAX_LITERAL_NODES = 1_500;
const MAX_EMBEDDED_MENU_ITEMS = 150;

function parseBoundedJsLiteral(source: string): unknown {
  let pos = 0;
  let nodes = 0;
  const len = Math.min(source.length, MAX_EMBEDDED_SLICE_CHARS);

  const skipWs = () => {
    while (pos < len) {
      const ch = source[pos]!;
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        pos++;
        continue;
      }
      if (ch === '/' && source[pos + 1] === '/') {
        pos += 2;
        while (pos < len && source[pos] !== '\n') pos++;
        continue;
      }
      if (ch === '/' && source[pos + 1] === '*') {
        const end = source.indexOf('*/', pos + 2);
        if (end === -1 || end + 2 > len) return;
        pos = end + 2;
        continue;
      }
      break;
    }
  };

  const readString = (): string => {
    const quote = source[pos++];
    let out = '';
    while (pos < len) {
      const ch = source[pos++];
      if (ch === quote) return out;
      if (ch === '\\') {
        if (pos >= len) throw new Error('unterminated escape');
        const esc = source[pos++];
        if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'u' && pos + 4 <= len) {
          const hex = source.slice(pos, pos + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('bad unicode');
          out += String.fromCharCode(Number.parseInt(hex, 16));
          pos += 4;
        } else out += esc;
      } else {
        out += ch;
      }
    }
    throw new Error('unterminated string');
  };

  const readValue = (depth: number): unknown => {
    if (depth > MAX_LITERAL_DEPTH || ++nodes > MAX_LITERAL_NODES) {
      throw new Error('bounds exceeded');
    }
    skipWs();
    if (pos >= len) throw new Error('unexpected eof');
    const ch = source[pos]!;
    if (ch === '"' || ch === "'") return readString();
    if (ch === '[') {
      pos++;
      const arr: unknown[] = [];
      skipWs();
      while (pos < len && source[pos] !== ']') {
        arr.push(readValue(depth + 1));
        skipWs();
        if (source[pos] === ',') {
          pos++;
          skipWs();
        } else if (source[pos] !== ']') {
          throw new Error('expected comma or ]');
        }
      }
      if (source[pos] !== ']') throw new Error('expected ]');
      pos++;
      return arr;
    }
    if (ch === '{') {
      pos++;
      const obj: Record<string, unknown> = {};
      skipWs();
      while (pos < len && source[pos] !== '}') {
        let key: string;
        if (source[pos] === '"' || source[pos] === "'") {
          key = readString();
        } else {
          const ident = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(pos, pos + 64));
          if (!ident) throw new Error('expected key');
          key = ident[0];
          pos += key.length;
        }
        skipWs();
        if (source[pos] !== ':') throw new Error('expected :');
        pos++;
        const val = readValue(depth + 1);
        if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
          Object.defineProperty(obj, key, {
            value: val,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
        skipWs();
        if (source[pos] === ',') {
          pos++;
          skipWs();
        } else if (source[pos] !== '}') {
          throw new Error('expected comma or }');
        }
      }
      if (source[pos] !== '}') throw new Error('expected }');
      pos++;
      return obj;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?/.exec(source.slice(pos, pos + 32));
      if (!numMatch) throw new Error('invalid number');
      pos += numMatch[0].length;
      if (/[A-Za-z0-9_$.]/.test(source[pos] ?? '')) throw new Error('invalid number suffix');
      return Number(numMatch[0]);
    }
    for (const [kw, val] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (source.startsWith(kw, pos) && !/[A-Za-z0-9_$]/.test(source[pos + kw.length] ?? '')) {
        pos += kw.length;
        return val;
      }
    }
    throw new Error('unsupported token');
  };

  try {
    const result = readValue(0);
    // Reject trailing expressions such as `const MENU = [...] + otherVar`
    while (pos < len && (source[pos] === ' ' || source[pos] === '\t')) pos++;
    const next = source[pos];
    if (next !== undefined && next !== ';' && next !== '\n' && next !== '\r') {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

function pickLocalizedText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.en === 'string' && record.en.trim()) return record.en;
    for (const candidate of Object.values(record)) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate;
    }
  }
  return '';
}

function cleanEmbeddedDescription(raw: string): string | undefined {
  const plain = decodeHtmlEntities(
    raw
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ).slice(0, 4000);
  return plain || undefined;
}

/**
 * Safely extracts static menu item arrays (`const MENU = [...]`) from inline
 * `<script>` tags using a bounded literal parser with zero JS execution.
 */
export function extractEmbeddedMenuItems(htmlContent: string): EmbeddedMenuItem[] {
  const items: EmbeddedMenuItem[] = [];
  const seen = new Set<string>();
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(htmlContent)) !== null) {
    const attrs = match[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const body = match[2] ?? '';
    const declRegex = /(?:^|[;\n\r])\s*(?:const|let|var)\s+MENU\s*=\s*\[/gi;
    let decl: RegExpExecArray | null;
    while ((decl = declRegex.exec(body)) !== null) {
      const bracketStart = body.indexOf('[', decl.index);
      if (bracketStart === -1) continue;
      const parsed = parseBoundedJsLiteral(
        body.slice(bracketStart, bracketStart + MAX_EMBEDDED_SLICE_CHARS),
      );
      if (!Array.isArray(parsed)) continue;

      const rawEntries: Record<string, unknown>[] = [];
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        if (Array.isArray(rec.items)) {
          for (const sub of rec.items) {
            if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
              rawEntries.push(sub as Record<string, unknown>);
            }
          }
        } else {
          rawEntries.push(rec);
        }
      }

      for (const rec of rawEntries) {
        if (items.length >= MAX_EMBEDDED_MENU_ITEMS) return items;
        const name = decodeHtmlEntities(pickLocalizedText(rec.name)).trim().slice(0, 160);
        if (!name) continue;
        const descRaw = pickLocalizedText(rec.description ?? rec.d);
        const description = descRaw ? cleanEmbeddedDescription(descRaw) : undefined;
        let priceText: string | undefined;
        if (typeof rec.price === 'number' && Number.isFinite(rec.price) && rec.price >= 0) {
          const formatted = Number.isInteger(rec.price) ? String(rec.price) : rec.price.toFixed(2);
          if (/^(0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(formatted)) priceText = formatted;
        } else if (typeof rec.price === 'string') {
          const trimmed = rec.price.trim();
          if (/^(0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(trimmed)) priceText = trimmed;
        }
        const rawCurrency = rec.currency ?? rec.priceCurrency;
        const currency =
          typeof rawCurrency === 'string' && /^[A-Z]{3}$/.test(rawCurrency)
            ? rawCurrency
            : undefined;
        const key = JSON.stringify({ name, description, priceText, currency });
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          name,
          ...(description ? { description } : {}),
          ...(priceText ? { price_text: priceText } : {}),
          ...(currency ? { price_currency: currency } : {}),
        });
      }
    }
  }
  return items;
}

export function decodeHtmlEntities(str: string): string {
  return str.replace(
    /&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g,
    (match, hex, dec, named) => {
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        return decodeCodePoint(cp);
      }
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        return decodeCodePoint(cp);
      }
      if (named !== undefined) {
        switch (named.toLowerCase()) {
          case 'amp':
            return '&';
          case 'lt':
            return '<';
          case 'gt':
            return '>';
          case 'quot':
            return '"';
          case 'apos':
            return "'";
          case 'nbsp':
            return ' ';
          default:
            return match;
        }
      }
      return match;
    },
  );
}
