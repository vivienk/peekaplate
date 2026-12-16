#!/usr/bin/env node
// Check the production Wrangler templates: a deploy from this repository
// must never switch off the owner workflow, 2.5D processing or Workers Logs, drop a
// binding a live route depends on, or carry a secret value. Names only, never values.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Leading whitespace and comments, so a trailing comma followed by a comment is still found.
const commentPrefix = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

/** Parse JSON with // and /* comments and trailing commas (Wrangler's jsonc), leaving strings untouched. */
export function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(i, end + 1);
      i = end;
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (char === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
      if (i === 0) throw new Error('Unterminated comment');
    } else if (char === ',' && /^\s*[}\]]/.test(text.slice(i + 1).replace(commentPrefix, ''))) {
      // Trailing comma outside a string (comments between it and the bracket are skipped).
    } else out += char;
  }
  return JSON.parse(out);
}

const flag = (name) => (config) => config.vars?.[name] === 'true' || `vars.${name} must be "true"`;
const https = (name) => (config) =>
  /^https:\/\/[^/?#\s]+\/?$/.test(config.vars?.[name] ?? '') ||
  `vars.${name} must be an https origin`;
const secret = (name) => (config) =>
  config.secrets?.required?.includes(name) || `secrets.required must list ${name}`;
const r2 = (binding) => (config) =>
  config.r2_buckets?.some((item) => item.binding === binding) || `missing R2 binding ${binding}`;
const durableObject = (name) => (config) =>
  config.durable_objects?.bindings?.some((item) => item.name === name) ||
  `missing Durable Object binding ${name}`;
const queue = (binding) => (config) =>
  config.queues?.producers?.some((item) => item.binding === binding) ||
  `missing queue producer ${binding}`;
const HYPERDRIVE_ID_RE = /^[a-f0-9]{32}$/;
const hyperdrive = (config, { stagingBindings, release, sharedHyperdriveId }) => {
  const bindings = config.hyperdrive?.filter((item) => item.binding === 'HYPERDRIVE') ?? [];
  if (bindings.length !== 1) return 'expected one HYPERDRIVE binding';
  const id = bindings[0].id;
  if (!release && id === 'SET_VERIFIED_PRODUCTION_HYPERDRIVE_ID') return true;
  if (typeof id !== 'string' || !HYPERDRIVE_ID_RE.test(id))
    return 'HYPERDRIVE requires a resolved production ID';
  if (release && sharedHyperdriveId !== undefined) {
    const staging = stagingBindings.filter(({ binding }) => binding === 'HYPERDRIVE');
    return (
      (config.name === 'peekaplate-api-production' &&
        config.vars?.APP_ENV === 'production' &&
        staging.length === 1 &&
        id === staging[0].id &&
        id === sharedHyperdriveId) ||
      'HYPERDRIVE shared binding approval must match the existing production API and its staging-named binding'
    );
  }
  return (
    !stagingBindings.some((binding) => binding.id === id) ||
    'HYPERDRIVE requires a dedicated production ID'
  );
};
const LUNA_SCOPE_PLACEHOLDER = 'SET_VERIFIED_PRODUCTION_LUNA_FALLBACK_SCOPE';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LUNA_LABEL_RE = /^[\p{L} '-]+$/u;
const normalizeLabel = (value) =>
  value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const lunaFallbackScope = (config, { release, approvedLunaScope }) => {
  const value = config.vars?.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE;
  if (!release) {
    if (value === LUNA_SCOPE_PLACEHOLDER) return true;
    return 'vars.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE requires the operator placeholder in the repository template';
  }
  if (!value || value === LUNA_SCOPE_PLACEHOLDER)
    return 'vars.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE requires the current production scope JSON for release';
  if (typeof value !== 'string' || value.length > 1024)
    return 'vars.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE must be a JSON string of at most 1024 characters';
  try {
    const parsed = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length === 2 &&
      typeof parsed.venueId === 'string' &&
      UUID_RE.test(parsed.venueId) &&
      Array.isArray(parsed.labels) &&
      parsed.labels.length >= 1 &&
      parsed.labels.length <= 2 &&
      parsed.labels.every(
        (label) =>
          typeof label === 'string' &&
          label.length >= 1 &&
          label.length <= 120 &&
          LUNA_LABEL_RE.test(label) &&
          normalizeLabel(label) === label,
      )
    )
      return (
        value === approvedLunaScope ||
        'vars.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE must match the current scope supplied in PEEKAPLATE_APPROVED_PRODUCTION_LUNA_FALLBACK_SCOPE'
      );
  } catch {
    // Fall through to error message.
  }
  return 'vars.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE must be strict JSON with a canonical lowercase venueId UUID and 1-2 normalized labels';
};
const logs = (config) =>
  config.observability?.enabled !== false &&
  config.observability?.logs?.enabled === true &&
  config.observability.logs.head_sampling_rate === 1 &&
  config.observability.logs.invocation_logs !== false
    ? true
    : 'observability.logs must be enabled at head_sampling_rate 1 with invocation logs';
const noSecretValues = (config) => {
  const leaked = (config.secrets?.required ?? []).filter((name) => name in (config.vars ?? {}));
  return leaked.length === 0 || `secret names must not appear in vars: ${leaked.join(', ')}`;
};

export const productionRules = {
  'backend/wrangler.production.jsonc': [
    flag('OWNER_WORKFLOW_ENABLED'),
    flag('INGREDIENT_ARTWORK_ENABLED'),
    https('PORTION_SERVICE_URL'),
    https('EXTRACTION_SERVICE_URL'),
    secret('PORTION_SERVICE_SECRET'),
    secret('EXTRACTION_SERVICE_SECRET'),
    secret('AUTH_ISSUER'),
    secret('MENU_TOKEN_SIGNING_JWK'),
    r2('INGESTION_REPORTS_BUCKET'),
    r2('OBSERVATION_ARCHIVE_BUCKET'),
    queue('INGESTION_QUEUE'),
    queue('OBSERVATION_QUEUE'),
    hyperdrive,
    lunaFallbackScope,
    logs,
    noSecretValues,
  ],
  // Portion-only host behind portions.peekaplate.app.
  'backend/wrangler.extraction.production.jsonc': [
    flag('EXTRACTION_PRODUCTION_ENABLED'),
    flag('EXTRACTION_PRODUCTION_PORTION_ONLY'),
    (config) =>
      config.vars?.PORTION_ANGLE_SERVICE_URL ===
        'https://extraction.peekaplate.app/v1/portion-angles' ||
      'vars.PORTION_ANGLE_SERVICE_URL must point at the production angle gateway',
    secret('EXTRACTION_SERVICE_SECRET'),
    secret('PORTION_ANGLE_SERVICE_TOKEN'),
    r2('SOURCE_BUCKET'),
    durableObject('EXTRACTOR'),
    logs,
    noSecretValues,
  ],
  // OCR, ingredient icons and the 2.5D angle gateway behind extraction.peekaplate.app.
  'backend/wrangler.ocr.production.jsonc': [
    flag('EXTRACTION_PRODUCTION_ENABLED'),
    (config) =>
      config.vars?.EXTRACTION_PRODUCTION_PORTION_ONLY === 'false' ||
      'vars.EXTRACTION_PRODUCTION_PORTION_ONLY must be "false"',
    secret('OPENROUTER_API_KEY'),
    secret('PORTION_ANGLE_SERVICE_TOKEN'),
    secret('EXTRACTION_SERVICE_SECRET'),
    r2('SOURCE_BUCKET'),
    r2('ANGLE_CACHE_BUCKET'),
    durableObject('EXTRACTOR'),
    durableObject('ANGLE_GENERATOR'),
    logs,
    noSecretValues,
  ],
};

/** Returns "<file>: <problem>" lines; empty when every production config passes. */
export function checkProductionConfigs(
  read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'),
  release = false,
  { sharedHyperdriveId, approvedLunaScope } = {},
) {
  const stagingBindings = parseJsonc(read('backend/wrangler.jsonc')).env.staging.hyperdrive;
  const context = { stagingBindings, release, sharedHyperdriveId, approvedLunaScope };
  const problems = [];
  for (const [path, rules] of Object.entries(productionRules)) {
    let config;
    try {
      config = parseJsonc(read(path));
    } catch {
      problems.push(`${path}: cannot read or parse config`);
      continue;
    }
    for (const rule of rules) {
      const result = rule(config, context);
      if (result !== true) problems.push(`${path}: ${result}`);
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkProductionConfigs(undefined, process.argv.includes('--release'), {
    sharedHyperdriveId: process.env.PEEKAPLATE_APPROVED_SHARED_HYPERDRIVE_ID,
    approvedLunaScope: process.env.PEEKAPLATE_APPROVED_PRODUCTION_LUNA_FALLBACK_SCOPE,
  });
  for (const problem of problems) console.error(`::error title=Production config::${problem}`);
  if (problems.length) process.exit(1);
  console.log(`Production configs OK (${Object.keys(productionRules).length} files).`);
}
