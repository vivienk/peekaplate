import { appendFile, readFile } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Reads Playwright JSON reports written in CI. Tests that passed only on retry become warning
// annotations and a step-summary row; this never changes the test step's own pass/fail result.

const escapeData = (value) =>
  String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (value) => escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');

export function annotation(type, message, { file, line, title }) {
  const properties = [
    file ? `file=${escapeProperty(file)}` : '',
    Number.isInteger(line) ? `line=${line}` : '',
    title ? `title=${escapeProperty(title)}` : '',
  ].filter(Boolean);
  return `::${type} ${properties.join(',')}::${escapeData(message)}`;
}

export function collectTests(report, workspace = process.cwd()) {
  const rootDir = report?.config?.rootDir ?? workspace;
  const tests = [];
  const visit = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        tests.push({
          file: relative(workspace, resolve(rootDir, spec.file ?? suite.file ?? ''))
            .split(sep)
            .join('/'),
          line: spec.line,
          title: [...titles, spec.title].join(' › '),
          project: test.projectName ?? '',
          status: test.status,
          attempts: test.results?.length ?? 0,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, [...titles, child.title]);
  };
  // Top-level suites are files; their titles are already in the annotation path.
  for (const suite of report?.suites ?? []) visit(suite, []);
  return tests;
}

export function summarize(label, report, workspace = process.cwd()) {
  if (!report) {
    return {
      evidence: true,
      lines: [annotation('warning', `${label}: no Playwright report was written.`, {})],
      row: `| ${label} | – | – | – | – | no report (run did not finish) |`,
      details: [],
    };
  }
  const tests = collectTests(report, workspace);
  const flaky = tests.filter((test) => test.status === 'flaky');
  const failed = tests.filter((test) => test.status === 'unexpected');
  const stats = report.stats ?? {};
  const errors = report.errors?.length ?? 0;
  const name = (test) => `${test.project ? `[${test.project}] ` : ''}${test.title}`;
  const lines = [
    ...flaky.map((test) =>
      annotation(
        'warning',
        `${name(test)} passed only after ${test.attempts - 1} retr${test.attempts === 2 ? 'y' : 'ies'}. The retry hid a failure: fix the test or the behavior.`,
        { file: test.file, line: test.line, title: 'Flaky test (passed on retry)' },
      ),
    ),
    ...failed.map((test) =>
      annotation('error', `${name(test)} failed.`, {
        file: test.file,
        line: test.line,
        title: 'Browser test failed',
      }),
    ),
  ];
  const seconds = Number.isFinite(stats.duration) ? `${Math.round(stats.duration / 1000)} s` : '–';
  return {
    evidence: flaky.length > 0 || failed.length > 0 || errors > 0,
    lines,
    row: `| ${label} | ${stats.expected ?? 0} | ${stats.flaky ?? 0} | ${stats.unexpected ?? 0} | ${stats.skipped ?? 0} | ${errors ? `${errors} run error(s), ` : ''}${seconds} |`,
    details: [
      ...flaky.map(
        (test) => `- Flaky (passed on retry): \`${test.file}:${test.line}\` ${name(test)}`,
      ),
      ...failed.map((test) => `- Failed: \`${test.file}:${test.line}\` ${name(test)}`),
    ],
  };
}

export async function readReport(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    // A missing or truncated report (the run was killed mid-write) is reported, not fatal.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function run(paths, environment = process.env, workspace = process.cwd()) {
  if (!paths.length) throw new Error('Usage: node scripts/playwright-summary.mjs <report.json>...');
  const results = [];
  for (const path of paths) {
    results.push(summarize(basename(path, '.json'), await readReport(path), workspace));
  }
  const evidence = results.some((result) => result.evidence);
  const summary = [
    '### Playwright',
    '',
    '| Run | Passed | Flaky | Failed | Skipped | Time |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    ...results.map((result) => result.row),
    '',
    ...results.flatMap((result) => result.details),
    '',
  ].join('\n');
  if (environment.GITHUB_STEP_SUMMARY) await appendFile(environment.GITHUB_STEP_SUMMARY, summary);
  if (environment.GITHUB_OUTPUT) {
    await appendFile(environment.GITHUB_OUTPUT, `evidence=${evidence}\n`);
  }
  return { evidence, lines: results.flatMap((result) => result.lines), summary };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2))
    .then(({ lines, summary }) => {
      for (const line of lines) console.log(line);
      if (!process.env.GITHUB_STEP_SUMMARY) console.log(summary);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
