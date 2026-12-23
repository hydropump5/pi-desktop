const test = require('node:test');
const assert = require('node:assert/strict');
const security = () => structuredClone(require('../packaging/findings/security.json'));
const licensing = () => structuredClone(require('../packaging/findings/licensing.json'));

test('both baselines recognize only acknowledged or upstream-pending records', async () => {
  const { securityBaseline, licensingBaseline } = await import('../packaging/findings.mjs');
  for (const status of ['investigating', 'acknowledged', 'upstream-pending', 'resolved']) {
    const audit = security(), legal = licensing();
    const active = status === 'acknowledged' || status === 'upstream-pending';
    const pkg = legal.npm[0];
    pkg.status = audit.npm[0].status = audit.rust[0].status = status;
    const baseline = securityBaseline(audit);
    for (const group of ['npm', 'rust']) {
      assert.equal(baseline[group].some(key => key.endsWith(audit[group][0].advisory)), active);
    }
    const match = licensingBaseline(legal);
    assert.equal(match('win32-x64', { ...pkg, name: pkg.package }), active ? pkg.id : undefined);
  }
});

test('invalid security records cannot broaden a baseline or override enforcement', async () => {
  const { securityBaseline } = await import('../packaging/findings.mjs');
  for (const mutate of [
    d => { d.npm[0].release = 'allow'; }, d => { d.npm[0].severity = 'unknown'; },
    d => { d.npm[0].advisory = '*'; }, d => { d.npm[0].status = 'accepted'; },
    d => { d.rust[0].kind = 'vulnerability'; }, d => { d.rust.push(d.rust[0]); },
    d => { d.upstream['@agegr/pi-web'] = '^0.23.0'; }, d => { delete d.inheritedFrom; },
  ]) {
    const data = security();
    mutate(data);
    assert.throws(() => securityBaseline(data));
  }
});

test('only a high upstream-pending npm record can be released with disclosure', async () => {
  const { securityBaseline } = await import('../packaging/findings.mjs');
  for (const status of ['investigating', 'acknowledged', 'upstream-pending', 'resolved']) {
    for (const severity of ['high', 'critical']) {
      const data = security();
      Object.assign(data.npm[0], { status, severity });
      assert.equal(securityBaseline(data).upstreamOnly.length, status === 'upstream-pending' && severity === 'high' ? 1 : 0);
    }
  }
});

test('licensing records require unique IDs, exact scopes and documented decisions', async () => {
  const { licensingBaseline } = await import('../packaging/findings.mjs');
  for (const mutate of [
    d => { d.npm[0].path = '*'; }, d => { d.npm[0].resolution = ''; },
    d => { d.npm[0].version = 'latest'; }, d => { d.npm[0].status = 'approved'; },
    d => { d.rust[0].host = '*'; }, d => { d.rust[0].packages[0].id = d.npm[0].id; },
    d => { d.npm.push({ ...d.npm[0], id: 'LIC-9999' }); },
  ]) {
    const data = licensing();
    mutate(data);
    assert.throws(() => licensingBaseline(data));
  }
});
