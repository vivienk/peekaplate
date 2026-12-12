import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkProductionConfigs, parseJsonc } from './check-production-config.mjs';

const real = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const edited = (target, change) => (path) => {
  const config = parseJsonc(real(path));
  if (path === target) change(config);
  return JSON.stringify(config);
};

test('the production templates retain required flags, bindings and logs', () => {
  assert.deepEqual(checkProductionConfigs(real), []);
});

test('parses Wrangler jsonc comments without touching URLs inside strings', () => {
  assert.deepEqual(parseJsonc('{\n  // note\n  "url": "https://a.test//x", /* c */ "n": 1,\n}'), {
    url: 'https://a.test//x',
    n: 1,
  });
});

test('removes trailing commas only outside strings, including before a comment', () => {
  assert.deepEqual(parseJsonc('{"scope": "a,]b, }", "list": [1, 2, // last\n],}'), {
    scope: 'a,]b, }',
    list: [1, 2],
  });
});

for (const [name, file, change, expected] of [
  [
    'owner workflow off',
    'backend/wrangler.production.jsonc',
    (c) => (c.vars.OWNER_WORKFLOW_ENABLED = 'false'),
    'OWNER_WORKFLOW_ENABLED',
  ],
  [
    'portion host disabled',
    'backend/wrangler.extraction.production.jsonc',
    (c) => (c.vars.EXTRACTION_PRODUCTION_ENABLED = 'false'),
    'EXTRACTION_PRODUCTION_ENABLED',
  ],
  [
    'gateway disabled',
    'backend/wrangler.ocr.production.jsonc',
    (c) => (c.vars.EXTRACTION_PRODUCTION_ENABLED = 'false'),
    'EXTRACTION_PRODUCTION_ENABLED',
  ],
  [
    'logs off',
    'backend/wrangler.ocr.production.jsonc',
    (c) => (c.observability = { enabled: false }),
    'observability.logs',
  ],
  [
    'portion service dropped',
    'backend/wrangler.production.jsonc',
    (c) => delete c.vars.PORTION_SERVICE_URL,
    'PORTION_SERVICE_URL',
  ],
  [
    'portion secret name dropped',
    'backend/wrangler.production.jsonc',
    (c) => (c.secrets.required = c.secrets.required.filter((n) => n !== 'PORTION_SERVICE_SECRET')),
    'PORTION_SERVICE_SECRET',
  ],
  [
    'angle gateway binding dropped',
    'backend/wrangler.ocr.production.jsonc',
    (c) =>
      (c.durable_objects.bindings = c.durable_objects.bindings.filter(
        (b) => b.name !== 'ANGLE_GENERATOR',
      )),
    'ANGLE_GENERATOR',
  ],
  [
    'production uses the staging database',
    'backend/wrangler.production.jsonc',
    (c) =>
      (c.hyperdrive[0].id = parseJsonc(
        real('backend/wrangler.jsonc'),
      ).env.staging.hyperdrive[0].id),
    'HYPERDRIVE',
  ],
  [
    'database binding dropped',
    'backend/wrangler.production.jsonc',
    (c) => delete c.hyperdrive,
    'HYPERDRIVE',
  ],
  [
    'secret value committed as a var',
    'backend/wrangler.extraction.production.jsonc',
    (c) => (c.vars.PORTION_ANGLE_SERVICE_TOKEN = 'synthetic'),
    'secret names must not appear in vars',
  ],
])
  test(`fails when ${name}`, () => {
    const problems = checkProductionConfigs(edited(file, change));
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], new RegExp(`^${file.replaceAll('.', '\\.')}: .*${expected}`));
  });

test('release preflight requires a resolved production-only Hyperdrive ID', () => {
  const path = 'backend/wrangler.production.jsonc';
  assert.match(checkProductionConfigs(real, true).join(' '), /HYPERDRIVE/);
  assert.deepEqual(
    checkProductionConfigs(
      edited(path, (c) => {
        c.hyperdrive[0].id = 'a'.repeat(32);
      }),
      true,
    ),
    [],
  );
});
