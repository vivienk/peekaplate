import { type Expression, parse as parseScript } from 'acorn';
import {
  type DefaultTreeAdapterTypes,
  defaultTreeAdapter,
  html,
  parseFragment,
  parse as parseHtml,
} from 'parse5';

const MENU_DECLARATION = /\bconst\s+MENU\b/;
const MAX_SCRIPT_LENGTH = 500_000;
const MAX_EVIDENCE_BYTES = 48_000;

type LiteralValue = string | number | boolean | null | LiteralValue[] | LiteralObject;

interface LiteralObject {
  fields: Map<string, LiteralValue>;
  start: number;
  end: number;
}

function isObject(value: LiteralValue | undefined): value is LiteralObject {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function readLiteral(node: Expression, depth = 0): LiteralValue {
  if (depth >= 8) throw new Error('Menu literal is too deeply nested');
  if (node.type === 'Literal') {
    const value = node.value;
    if (
      (typeof value === 'string' && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value)) ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean' ||
      value === null
    )
      return value;
  }
  if (node.type === 'ArrayExpression')
    return node.elements.map((item) => {
      if (!item || item.type === 'SpreadElement') throw new Error('Expected a literal list item');
      return readLiteral(item, depth + 1);
    });
  if (node.type === 'ObjectExpression') {
    const fields = new Map<string, LiteralValue>();
    for (const property of node.properties) {
      if (
        property.type !== 'Property' ||
        property.kind !== 'init' ||
        property.computed ||
        property.shorthand ||
        property.method
      )
        throw new Error('Expected a literal menu field');
      const key = property.key;
      const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? key.value : null;
      if (typeof name !== 'string' || name === '__proto__' || fields.has(name))
        throw new Error('Ambiguous menu field');
      fields.set(name, readLiteral(property.value, depth + 1));
    }
    return { fields, start: node.start, end: node.end };
  }
  throw new Error('Expected a static menu literal');
}

function menuScript(content: string): string | null {
  if (!MENU_DECLARATION.test(content)) return null;
  const document = parseHtml(content, { sourceCodeLocationInfo: true });
  const stack: DefaultTreeAdapterTypes.Node[] = [document];
  let script: string | null = null;
  while (stack.length > 0) {
    const node = stack.pop()!;
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child);
    if (
      !defaultTreeAdapter.isElementNode(node) ||
      node.tagName !== 'script' ||
      node.namespaceURI !== html.NS.HTML ||
      node.attrs.some((attribute) => attribute.name === 'src')
    )
      continue;
    const type = node.attrs
      .find((attribute) => attribute.name === 'type')
      ?.value.trim()
      .toLowerCase();
    if (type && type !== 'text/javascript' && type !== 'application/javascript') continue;
    const location = node.sourceCodeLocation;
    if (!location?.startTag || !location.endTag) continue;
    const code = content.slice(location.startTag.endOffset, location.endTag.startOffset);
    if (!MENU_DECLARATION.test(code)) continue;
    if (script !== null || code.length > MAX_SCRIPT_LENGTH) return null;
    script = code;
  }
  return script;
}

function localizedText(value: LiteralValue | undefined): string | null {
  if (isObject(value))
    return localizedText(value.fields.get('en')) ?? localizedText(value.fields.get('es'));
  return typeof value === 'string' ? value.trim() || null : null;
}

function limitText(value: string, maxLength: number): string | null {
  return (
    value
      .trim()
      .slice(0, maxLength)
      .replace(/[\uD800-\uDFFF]$/u, '')
      .trimEnd() || null
  );
}

function descriptionText(value: LiteralValue | undefined): string | null {
  const text = localizedText(value);
  if (!text) return null;
  if (!/[<&]/.test(text)) return limitText(text, 4000);

  const chunks: string[] = [];
  const stack: DefaultTreeAdapterTypes.Node[] = [parseFragment(text)];
  while (stack.length) {
    const node = stack.pop()!;
    if (defaultTreeAdapter.isTextNode(node)) chunks.push(node.value);
    if (defaultTreeAdapter.isElementNode(node)) {
      if (node.tagName === 'script' || node.tagName === 'style') continue;
      if (node.tagName === 'br' || node.tagName === 'p' || node.tagName === 'div') chunks.push(' ');
    }
    if ('childNodes' in node)
      for (let index = node.childNodes.length - 1; index >= 0; index--)
        stack.push(node.childNodes[index]!);
  }
  return limitText(chunks.join('').replace(/\s+/gu, ' '), 4000);
}

function dishRows(groups: LiteralValue[]): LiteralObject[] {
  return groups.flatMap((group) => {
    if (!isObject(group)) throw new Error('Expected a menu object');
    const items = group.fields.get('items');
    if (items === undefined) return [group];
    if (!Array.isArray(items) || !items.every(isObject))
      throw new Error('Expected a list of dishes');
    return items;
  });
}

/**
 * Read a narrowly supported inline data format without executing the website.
 * Exact row text stays attached to the resulting private review draft.
 */
export function extractStaticMenu(content: string, maxDishes: number) {
  const script = menuScript(content);
  if (script === null) return [];
  try {
    const program = parseScript(script, { ecmaVersion: 'latest', sourceType: 'script' });
    const declarations = program.body.flatMap((statement) =>
      statement.type === 'VariableDeclaration' && statement.kind === 'const'
        ? statement.declarations.filter(
            (declaration) => declaration.id.type === 'Identifier' && declaration.id.name === 'MENU',
          )
        : [],
    );
    const menu = declarations[0]?.init;
    if (declarations.length !== 1 || menu?.type !== 'ArrayExpression') return [];
    const groups = readLiteral(menu);
    if (!Array.isArray(groups)) return [];
    const rows = dishRows(groups);
    if (rows.length > maxDishes) return [];

    let evidenceBytes = 0;
    return rows.map(({ fields, start, end }) => {
      const name = limitText(localizedText(fields.get('name')) ?? '', 160);
      const sourceText = script.slice(start, end);
      evidenceBytes += Buffer.byteLength(JSON.stringify(sourceText), 'utf8');
      if (!name || sourceText.includes('\0') || evidenceBytes > MAX_EVIDENCE_BYTES)
        throw new Error('Invalid dish name or evidence length');

      const amount = fields.get('price');
      const price = typeof amount === 'number' || typeof amount === 'string' ? String(amount) : '';
      const currency = fields.get('currency') ?? fields.get('priceCurrency');
      return {
        name,
        description: descriptionText(fields.get('description') ?? fields.get('d')),
        price: /^(0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(price) ? price : null,
        currency: typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null,
        sourceText,
      };
    });
  } catch {
    return [];
  }
}
