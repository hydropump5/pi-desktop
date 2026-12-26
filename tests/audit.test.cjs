const test = require('node:test');
const assert = require('node:assert/strict');

function fixture() {
  const lock = { packages: {
    'node_modules/@agegr/pi-web': { version: '0.25.0' },
    'node_modules/@earendil-works/pi-coding-agent': { version: '1.11.0' },
    'node_modules/parse5': { version: '7.3.0' },
  } };
  const advisory = { name: 'parse5', severity: 'high', url: 'https://github.com/advisories/GHSA-wp8c-jm64-5g84' };
  const finding = { name: 'parse5', nodes: ['node_modules/parse5'], severity: 'high', isDirect: false, via: [advisory] };
  const report = { auditReportVersion: 2, vulnerabilities: {
    parse5: finding,
    '@agegr/pi-web': { name: '@agegr/pi-web', nodes: ['node_modules/@agegr/pi-web'], severity: 'high', isDirect: true, via: ['parse5'] },
  }, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 2, critical: 0, total: 2 } } };
  return { lock, report, finding, advisory };
}

test('a high upstream-pending finding is flagged but does not block a release', async t => {
  const { checkNpm } = await import('../packaging/audit.mjs');
  const { report, lock } = fixture();
  const log = t.mock.method(console, 'log', () => {});
  const flagged = () => log.mock.calls.some(c => /::warning::Releasing with a known upstream advisory: parse5@7\.3\.0 high GHSA-wp8c-jm64-5g84/.test(c.arguments[0]));
  assert.equal(checkNpm(report, lock, 1), 1);
  assert.equal(flagged(), false);
  assert.equal(checkNpm(report, lock, 1, true), 1);
  assert.equal(flagged(), true);
  report.vulnerabilities = {};
  Object.assign(report.metadata.vulnerabilities, { total: 0, high: 0 });
  assert.equal(checkNpm(report, lock, 0, true), 0);
  assert.throws(() => checkNpm(report, lock, 1), /exit status/);
});

test('a changed advisory, version, path, upstream pin or invalid audit fails closed', async () => {
  const { checkNpm } = await import('../packaging/audit.mjs');
  for (const change of [
    f => { f.advisory.url = 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc'; },
    f => { f.advisory.severity = 'critical'; },
    f => { f.finding.nodes.push('node_modules/nested/node_modules/parse5'); },
    f => { f.lock.packages['node_modules/parse5'].version = '8.0.0'; },
    f => { f.lock.packages['node_modules/@agegr/pi-web'].version = '0.24.0'; },
    f => { f.lock.packages['node_modules/@earendil-works/pi-coding-agent'].version = '1.12.0'; },
    f => { f.report.error = 'registry unavailable'; },
    f => { f.report.metadata.vulnerabilities.total = 0; },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => checkNpm(f.report, f.lock, 1));
    assert.throws(() => checkNpm(f.report, f.lock, 1, true));
  }
});

test('RustSec warnings are pinned separately and never excuse a vulnerability', async () => {
  const { checkRust } = await import('../packaging/audit.mjs');
  const warning = { kind: 'unmaintained', package: { name: 'zvariant', version: '5.15.1' }, advisory: { id: 'RUSTSEC-2026-0370' } };
  const report = { vulnerabilities: { count: 0, found: false, list: [] }, warnings: { unmaintained: [warning] } };
  assert.equal(checkRust(report), 1);
  warning.package.version = '5.15.2';
  assert.throws(() => checkRust(report), /require review/);
  report.vulnerabilities.found = true;
  assert.throws(() => checkRust(report), /RustSec vulnerability/);
});
