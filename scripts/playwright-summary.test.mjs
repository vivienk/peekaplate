import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { annotation, collectTests, run, summarize } from './playwright-summary.mjs';

// Shape copied from a real Playwright 1.64 JSON report with one test of each outcome.
const report = (workspace) => ({
  config: { rootDir: join(workspace, 'tests/e2e') },
  suites: [
    {
      title: 'tracking-outbox.spec.ts',
      file: 'tracking-outbox.spec.ts',
      specs: [
        {
          title: 'passes',
          file: 'tracking-outbox.spec.ts',
          line: 2,
          tests: [{ projectName: 'chromium', status: 'expected', results: [{}] }],
        },
      ],
      suites: [
        {
          title: 'outbox',
          file: 'tracking-outbox.spec.ts',
          specs: [
            {
              title: 'a retried event keeps its identity, even across a reload',
              file: 'tracking-outbox.spec.ts',
              line: 454,
              tests: [{ projectName: 'chromium', status: 'flaky', results: [{}, {}] }],
            },
            {
              title: 'always fails',
              file: 'tracking-outbox.spec.ts',
              line: 470,
              tests: [{ projectName: 'chromium', status: 'unexpected', results: [{}, {}] }],
            },
            {
              title: 'skipped',
              file: 'tracking-outbox.spec.ts',
              line: 480,
              tests: [{ projectName: 'chromium', status: 'skipped', results: [{}] }],
            },
          ],
        },
      ],
    },
  ],
  errors: [],
  stats: { duration: 61_400, expected: 1, skipped: 1, unexpected: 1, flaky: 1 },
});

test('collects repository-relative locations with describe titles', () => {
  const tests = collectTests(report('/repo'), '/repo');
  assert.deepEqual(
    tests.map(({ file, line, title, status }) => [file, line, title, status]),
    [
      ['tests/e2e/tracking-outbox.spec.ts', 2, 'passes', 'expected'],
      [
        'tests/e2e/tracking-outbox.spec.ts',
        454,
        'outbox › a retried event keeps its identity, even across a reload',
        'flaky',
      ],
      ['tests/e2e/tracking-outbox.spec.ts', 470, 'outbox › always fails', 'unexpected'],
      ['tests/e2e/tracking-outbox.spec.ts', 480, 'outbox › skipped', 'skipped'],
    ],
  );
});

test('a test that passed on retry becomes a warning, a failure an error', () => {
  const result = summarize('core-1', report('/repo'), '/repo');
  assert.equal(result.evidence, true);
  assert.equal(result.lines.length, 2);
  assert.match(
    result.lines[0],
    /^::warning file=tests\/e2e\/tracking-outbox\.spec\.ts,line=454,title=Flaky test \(passed on retry\)::\[chromium\] outbox › a retried event .* passed only after 1 retry\./,
  );
  assert.match(result.lines[1], /^::error file=tests\/e2e\/tracking-outbox\.spec\.ts,line=470,/);
  assert.equal(result.row, '| core-1 | 1 | 1 | 1 | 1 | 61 s |');
});

test('a clean run produces no annotations and no evidence upload', () => {
  const clean = report('/repo');
  clean.suites[0].suites = [];
  clean.stats = { duration: 1_000, expected: 1, skipped: 0, unexpected: 0, flaky: 0 };
  const result = summarize('workspace-1', clean, '/repo');
  assert.equal(result.evidence, false);
  assert.deepEqual(result.lines, []);
});

test('escapes workflow-command separators in titles and messages', () => {
  assert.equal(
    annotation('warning', '50% done\nnext', { file: 'a,b.ts', line: 3, title: 'x: y' }),
    '::warning file=a%2Cb.ts,line=3,title=x%3A y::50%25 done%0Anext',
  );
});

test('writes the step summary and output, and flags a missing report', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'peekaplate-playwright-summary-'));
  try {
    const summaryFile = join(dir, 'summary.md');
    const outputFile = join(dir, 'output');
    await writeFile(join(dir, 'core-1.json'), JSON.stringify(report(dir)));
    const result = await run(
      [join(dir, 'core-1.json'), join(dir, 'posthog.json')],
      { GITHUB_STEP_SUMMARY: summaryFile, GITHUB_OUTPUT: outputFile },
      dir,
    );
    assert.equal(result.evidence, true);
    assert.equal(await readFile(outputFile, 'utf8'), 'evidence=true\n');
    const summary = await readFile(summaryFile, 'utf8');
    assert.match(summary, /\| core-1 \| 1 \| 1 \| 1 \| 1 \| 61 s \|/);
    assert.match(summary, /\| posthog \| – \| – \| – \| – \| no report/);
    assert.match(summary, /Flaky \(passed on retry\): `tests\/e2e\/tracking-outbox\.spec\.ts:454`/);
    assert.ok(result.lines.some((line) => line.startsWith('::warning ::posthog: no Playwright')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a truncated report is flagged like a missing one, and the other reports still summarize', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'peekaplate-playwright-summary-'));
  try {
    const outputFile = join(dir, 'output');
    await writeFile(join(dir, 'core-1.json'), JSON.stringify(report(dir)));
    await writeFile(join(dir, 'core-2.json'), '{"suites":[');
    const result = await run(
      [join(dir, 'core-1.json'), join(dir, 'core-2.json')],
      { GITHUB_OUTPUT: outputFile },
      dir,
    );
    assert.equal(await readFile(outputFile, 'utf8'), 'evidence=true\n');
    assert.match(result.summary, /\| core-1 \| 1 \| 1 \| 1 \| 1 \| 61 s \|/);
    assert.match(result.summary, /\| core-2 \| – \| – \| – \| – \| no report/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('requires at least one report path', async () => {
  await assert.rejects(run([], {}), /Usage/);
});
