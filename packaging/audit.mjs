// No npm install needed. Scope the review to the exact upstream graph, not a
// vulnerability count. A release tag accepts a high advisory only while its exact
// record is upstream-pending; it is flagged here and in the release notes.
import assert from 'node:assert/strict';
import { readFileSync, appendFileSync } from 'node:fs';
import { securityBaseline } from './findings.mjs';

const web = '@agegr/pi-web';
const sdk = '@earendil-works/pi-coding-agent';
const { parents, upstream: pins, npm: expected, rust: unmaintained, upstreamOnly } = securityBaseline();
const levels = ['info', 'low', 'moderate', 'high', 'critical'];
const version = (lock, name) => lock.packages[`node_modules/${name}`]?.version;

function compare(current, known) {
  const changes = current.filter(item => !known.includes(item));
  for (const item of current) console.log(`${known.includes(item) ? 'Known' : 'Review'}: ${item}`);
  for (const item of known) if (!current.includes(item)) console.log(`::notice::No longer reported; recheck baseline: ${item}`);
  assert.equal(changes.length, 0, 'New or changed audit findings require review');
  return current.length;
}

export function checkNpm(report, lock, status, release = false) {
  const entries = Object.entries(report.vulnerabilities);
  const counts = report.metadata.vulnerabilities;
  assert.ok(report.auditReportVersion === 2 && !report.error && counts.total === entries.length &&
    levels.every(level => counts[level] === entries.filter(([, v]) => v.severity === level).length),
    'Incomplete npm audit report');
  assert.equal(status, counts.high || counts.critical ? 1 : 0, 'Unexpected npm audit exit status');
  const current = [];
  for (const [name, finding] of entries) {
    const path = `node_modules/${name}`;
    assert.deepEqual(finding.nodes, [path], 'New dependency path requires review');
    const pkg = lock.packages[path];
    assert.ok(pkg?.version && finding.name === name && finding.via.length > 0, 'Invalid npm finding');
    for (const advisory of finding.via) {
      if (typeof advisory === 'string') {
        assert.ok(Object.hasOwn(parents, name) && parents[name].includes(advisory) && Object.hasOwn(report.vulnerabilities, advisory), 'Unexpected advisory chain');
        continue;
      }
      const id = /^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9-]+)$/.exec(advisory.url)?.[1];
      assert.ok(id && advisory.name === name && advisory.severity === finding.severity && !finding.isDirect,
        'Unexpected direct dependency, advisory or severity');
      current.push(`${name}@${pkg.version} ${advisory.severity} ${id}`);
    }
  }
  if (entries.length) {
    assert.ok(current.length && version(lock, web) === pins[web] && version(lock, sdk) === pins[sdk],
      'Reassess remaining findings against the new upstream packages');
    for (const [name, finding] of entries) {
      if (name === web || name === sdk) {
        const worst = Math.max(...finding.via.map(dep => levels.indexOf(report.vulnerabilities[dep]?.severity)));
        assert.equal(finding.severity, levels[worst], 'Changed inherited severity');
      }
    }
  }
  const count = compare(current, expected);
  if (release) {
    const severe = current.filter(item => / (high|critical) /.test(item));
    const blocked = severe.filter(item => !upstreamOnly.includes(item));
    if (blocked.length) throw Error(`Release blocked: ${blocked.join(', ')}`);
    for (const item of severe) console.log(`::warning::Releasing with a known upstream advisory: ${item}`);
  }
  return count;
}

export function checkRust(report) {
  assert.ok(report.vulnerabilities.count === 0 && report.vulnerabilities.list.length === 0 && !report.vulnerabilities.found,
    'RustSec vulnerability: review cargo audit output');
  const current = Object.values(report.warnings).flat().map(w =>
    `${w.package.name}@${w.package.version} ${w.kind} ${w.advisory?.id}`);
  return compare(current, unmaintained);
}

async function upstream(lock) {
  for (const name of [web, sdk]) {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    assert.ok(response.ok, `Cannot check ${name}: HTTP ${response.status}`);
    const latest = await response.json();
    const pinned = version(lock, name);
    assert.equal(latest.name, name);
    for (const v of [pinned, latest.version]) assert.match(v, /^\d+\.\d+\.\d+$/);
    const line = `${name}: pinned ${pinned}, published ${latest.version}`;
    console.log(pinned === latest.version ? line : `::notice::${line}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  }
}

if (import.meta.main) {
  const [mode, file, status] = process.argv.slice(2);
  const json = path => JSON.parse(readFileSync(path, 'utf8'));
  if (mode === 'upstream') await upstream(json('package-lock.json'));
  else {
    assert.ok(mode === 'npm' || mode === 'rust');
    const count = mode === 'npm'
      ? checkNpm(json(file), json('package-lock.json'), Number(status), process.env.GITHUB_REF_TYPE === 'tag')
      : checkRust(json(file));
    if (count) console.log(`::warning::${count} known ${mode} finding(s) remain. See audit log.`);
  }
}
