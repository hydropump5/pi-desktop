// Keep the security workflow dependency-free and independent of its working directory.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => JSON.parse(readFileSync(new URL(`./findings/${name}.json`, import.meta.url), 'utf8'));
const hosts = ['win32-x64', 'linux-x64', 'darwin-arm64'];
const semver = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const packageName = /^(?:@[\w.-]+\/)?[\w.-]+$/;

function fields(row, keys) {
  assert.deepEqual(Object.keys(row).sort(), keys.split(' ').sort(), 'Unexpected or missing baseline fields');
}

function text(value) {
  assert.ok(typeof value === 'string' && value.trim() && value.trim() === value, 'Expected nonempty baseline text');
}

function unique(seen, key) {
  assert.ok(!seen.has(key), `Duplicate baseline entry: ${key}`);
  seen.add(key);
}

function active(row) {
  assert.match(row.package, packageName);
  assert.match(row.version, semver);
  assert.ok(['investigating', 'acknowledged', 'upstream-pending', 'resolved'].includes(row.status), 'Invalid finding status');
  return row.status === 'acknowledged' || row.status === 'upstream-pending';
}

export function securityBaseline(data = read('security')) {
  fields(data, 'upstream inheritedFrom npm rust');
  const names = '@agegr/pi-web @earendil-works/pi-coding-agent';
  fields(data.upstream, names);
  fields(data.inheritedFrom, names);
  for (const [name, version] of Object.entries(data.upstream)) {
    assert.match(version, semver);
    const deps = data.inheritedFrom[name];
    assert.ok(Array.isArray(deps) && new Set(deps).size === deps.length, 'Invalid advisory chain');
    for (const dep of deps) assert.match(dep, packageName);
  }
  const seen = new Set();
  const upstreamOnly = [];
  function findings(rows, npm) {
    assert.ok(Array.isArray(rows));
    const known = [];
    for (const row of rows) {
      fields(row, `package version ${npm ? 'severity' : 'kind'} advisory status reason resolution`);
      text(row.reason);
      text(row.resolution);
      assert.match(row.advisory, npm ? /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/ : /^RUSTSEC-\d{4}-\d{4}$/);
      if (npm) assert.ok(['info', 'low', 'moderate', 'high', 'critical'].includes(row.severity), 'Invalid severity');
      else assert.equal(row.kind, 'unmaintained');
      unique(seen, `${row.package}@${row.version} ${row.advisory}`);
      const key = `${row.package}@${row.version} ${row.severity ?? row.kind} ${row.advisory}`;
      if (active(row)) known.push(key);
      // Only a high npm advisory awaiting an upstream fix may be disclosed instead of blocking a tag.
      if (npm && row.severity === 'high' && row.status === 'upstream-pending') upstreamOnly.push(key);
    }
    return known;
  }
  return { upstream: data.upstream, parents: data.inheritedFrom, npm: findings(data.npm, true), rust: findings(data.rust, false), upstreamOnly };
}

export function licensingBaseline(data = read('licensing')) {
  fields(data, 'npm rust');
  assert.ok(Array.isArray(data.npm) && Array.isArray(data.rust));
  const ids = new Set(), scopes = new Set(), known = new Map();
  const key = (location, pkg) => JSON.stringify([location, pkg.name, pkg.version, pkg.license]);
  function add(row, location) {
    assert.match(row.id, /^LIC-\d{3,}$/);
    unique(ids, row.id);
    text(row.license);
    const scope = key(location, { ...row, name: row.package });
    unique(scopes, scope);
    if (active(row)) known.set(scope, row.id);
  }
  for (const row of data.npm) {
    fields(row, 'id package version license path status reason resolution');
    text(row.reason);
    text(row.resolution);
    assert.ok([`node_modules/${row.package}`, `{npm}/node_modules/${row.package}`].includes(row.path), 'Invalid notice path');
    add(row, row.path);
  }
  for (const group of data.rust) {
    fields(group, 'host reason resolution packages');
    assert.ok(hosts.includes(group.host) && Array.isArray(group.packages), 'Invalid target group');
    text(group.reason);
    text(group.resolution);
    for (const row of group.packages) {
      fields(row, 'id package version license status');
      add(row, group.host);
    }
  }
  return (host, pkg) => {
    if (!hosts.includes(host)) return undefined;
    if (pkg.path === undefined) return known.get(key(host, pkg));
    const npm = host === 'win32-x64' ? 'node/node_modules/npm' : 'node/lib/node_modules/npm';
    if (pkg.path.startsWith(`${npm}/`)) return known.get(key(`{npm}${pkg.path.slice(npm.length)}`, pkg));
    if (pkg.path.startsWith('node_modules/')) return known.get(key(pkg.path, pkg));
    return undefined;
  };
}

// Exact npm records with no upstream notice to include. A release may ship these,
// but must list them. Rust records and every other status still block.
export function disclosedNotices(data = read('licensing')) {
  licensingBaseline(data);
  return data.npm.filter(row => row.status === 'upstream-pending');
}
