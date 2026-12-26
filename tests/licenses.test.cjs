const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, dirname } = require('node:path');

function fixture(t, unix = false) {
  const stage = mkdtempSync(join(tmpdir(), 'pi-license-test-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  const lock = { packages: {} };
  const file = (path, contents) => {
    const dest = join(stage, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  };
  const pkg = (path, name, version, license) => {
    const manifest = { name, version, license };
    file(`${path}/package.json`, JSON.stringify(manifest));
    if (path.startsWith('node_modules/')) lock.packages[path] = manifest;
  };
  const npm = unix ? 'node/lib/node_modules/npm' : 'node/node_modules/npm';
  pkg(npm, 'npm', '11.0.0', 'Artistic-2.0');
  pkg('node_modules/@agegr/pi-web', '@agegr/pi-web', '1.0.0', 'MIT');
  pkg('node_modules/@earendil-works/pi-coding-agent', '@earendil-works/pi-coding-agent', '2.0.0', 'MIT');
  file(`${npm}/lib/license.js`, 'not a license document');
  file('node/LICENSE', 'Node notice');
  file(`${npm}/LICENSE`, 'npm notice');
  file('node_modules/@agegr/pi-web/LICENSE', 'Web notice');
  return { stage, file, pkg, lock, pins: { piWeb: '1.0.0', piSdk: '2.0.0' } };
}

test('rehearsal gaps are scoped to package identity, path, platform and declaration', async () => {
  const { knownGap } = await import('../packaging/licenses.mjs');
  const pkg = { name: '@npmcli/agent', version: '4.0.2', license: 'ISC', path: 'node/node_modules/npm/node_modules/@npmcli/agent' };
  assert.equal(knownGap('win32-x64', pkg), true);
  assert.equal(knownGap('linux-x64', pkg), false);
  assert.equal(knownGap('linux-x64', { ...pkg, path: pkg.path.replace('node/', 'node/lib/') }), true);
  for (const change of [{ license: 'MIT' }, { version: '4.0.3' }, { path: 'node_modules/@npmcli/agent' }]) {
    assert.equal(knownGap('win32-x64', { ...pkg, ...change }), false);
  }
  const apple = { name: 'objc2', version: '0.6.5', license: 'MIT' };
  assert.equal(knownGap('darwin-arm64', apple), false, 'A resolved gap must block if it recurs');
  const { licensingBaseline } = await import('../packaging/findings.mjs');
  const data = structuredClone(require('../packaging/findings/licensing.json'));
  for (const row of data.rust[0].packages) row.status = 'acknowledged';
  const match = licensingBaseline(data);
  assert.equal(match('darwin-arm64', apple), 'LIC-005');
  assert.equal(match('linux-x64', apple), undefined);
  assert.equal(match('darwin-arm64', { ...apple, name: 'objc2-new' }), undefined);
});

test('smoke verifies all three embedded documents and waives only disclosed release issues', async t => {
  const { verifyLegal } = await import('../packaging/licenses.mjs');
  const docs = { LICENSE: Buffer.from('MIT'), credits: Buffer.from('authors'), notices: Buffer.from('notices') };
  const binary = Buffer.concat(Object.values(docs));
  const inventory = { runtime: {}, issues: ['known gap'], unexpected: [], disclosed: [] };
  verifyLegal(binary, docs, inventory, false);
  assert.throws(() => verifyLegal(binary, docs, inventory, true), /known gap/);
  verifyLegal(binary, docs, { ...inventory, issues: [] }, true);
  const log = t.mock.method(console, 'log', () => {});
  verifyLegal(binary, docs, { ...inventory, disclosed: ['known gap'] }, true);
  assert.match(log.mock.calls[0].arguments[0], /::warning::.*known gap/);
  assert.throws(() => verifyLegal(binary, docs, { ...inventory, issues: ['known gap', 'new gap'], disclosed: ['known gap'] }, true), /failed: new gap(?:\s|$)/);
  for (const name of Object.keys(docs)) {
    assert.throws(() => verifyLegal(binary, { ...docs, [name]: Buffer.from('changed') }, inventory, false), /stale embedded/);
  }
  assert.throws(() => verifyLegal(binary, docs, { ...inventory, unexpected: ['drift'] }, false), /drift/);
  assert.throws(() => verifyLegal(binary, docs, { ...inventory, runtime: null }, false), /runtime inventory/);
});

test('license triage preserves compound obligations and uncertain declarations', async () => {
  const { declaration, reviewReason } = await import('../packaging/licenses.mjs');
  assert.equal(declaration({ licenses: [{ type: 'Apache 2.0' }] }), 'Apache 2.0');
  assert.equal(declaration({ licenses: [{ type: 'MIT' }, { type: 'BSD' }] }), null);
  assert.equal(reviewReason('Apache-2.0 OR MIT'), null);
  for (const license of [null, 'UNLICENSED', 'SEE LICENSE IN COPYING', 'MPL-2.0', 'MIT AND Apache-2.0', 'CC-BY-4.0', 'LGPL-3.0-or-later', 'Custom']) {
    assert.ok(reviewReason(license), license);
  }
});

for (const unix of [true, false]) test(`staged notices, npm layout and nested packages (unix=${unix})`, async t => {
  const { stagedInventory, stageProblems } = await import('../packaging/licenses.mjs');
  const { stage, pins, lock, file, pkg } = fixture(t, unix);
  pkg('node_modules/@agegr/pi-web/node_modules/example', 'example', '1.0.0', 'MIT');
  file('node_modules/@agegr/pi-web/node_modules/example/NOTICE.txt', 'Web notice');
  file('node_modules/@earendil-works/pi-coding-agent/THIRD_PARTY_NOTICES/other.txt', 'Separate notice');
  const texts = new Map();
  const report = stagedInventory(stage, pins, texts);
  assert.equal(report.packages.length, 4);
  assert.equal(report.documents.length, 5);
  assert.equal(texts.size, 4);
  assert.equal(report.packages.find(pkg => pkg.name === 'example').documents.length, 1);
  assert.deepEqual(stageProblems(report, lock), []);
  assert.ok(!JSON.stringify(report).includes(stage));
  assert.throws(() => stagedInventory(stage, { ...pins, piSdk: '3.0.0' }, new Map()), /stale/);
});

test('flag a missing notice, lock drift, LGPL and example binaries only when present in the stage', async t => {
  const { stagedInventory, stageProblems } = await import('../packaging/licenses.mjs');
  const { stage, pins, lock, file, pkg } = fixture(t);
  file('node/LICENSE', '');
  file('node_modules/example/doom-overlay/doom.wasm', 'binary fixture');
  pkg('node_modules/example', 'example', '1', 'LGPL-3.0-or-later');
  lock.packages['node_modules/example'].version = '2';
  const issues = stageProblems(stagedInventory(stage, pins, new Map()), lock).join('\n');
  for (const pattern of [/node\/LICENSE/, /lockfile/, /LGPL/, /game example/]) assert.match(issues, pattern);
});

test('supplements require a specific package, version, declaration and collected text', async () => {
  const { supplement } = await import('../packaging/notices.mjs');
  const pkg = { name: '@earendil-works/pi-mcp', version: '1.11.0', license: 'MIT' };
  const path = 'packaging/licenses/pi-sdk-1.11.0.txt';
  const texts = new Map([['digest', { labels: [path], text: 'SDK notice' }]]);
  assert.deepEqual(supplement(pkg, texts), { path, digest: 'digest' });
  for (const change of [{ name: '@earendil-works/pi-other' }, { version: '1.10.1' }, { license: 'ISC' }]) {
    assert.equal(supplement({ ...pkg, ...change }, texts), null);
  }
  assert.equal(supplement(pkg, new Map()), null);
  assert.equal(supplement({ name: 'alloc-stdlib', version: '0.3.0', license: 'BSD-3-Clause' }, texts), null);
});

test('every resolved macOS crate has an exact supplement with both upstream copyrights', async () => {
  const { supplement } = await import('../packaging/notices.mjs');
  const path = 'packaging/licenses/supplements.txt';
  const text = require('node:fs').readFileSync(join(__dirname, '..', path), 'utf8');
  assert.match(text, /Copyright 2026 Mads Marquart\s+Permission is hereby granted/);
  assert.match(text, /Copyright \(c\) Steven Sheldon\s+Permission is hereby granted/);
  const [group] = require('../packaging/findings/licensing.json').rust;
  assert.equal(group.packages.length, 11);
  for (const { package: name, version, license, status } of group.packages) {
    assert.equal(status, 'resolved');
    const texts = new Map([['digest', { labels: [path], text }]]);
    assert.deepEqual(supplement({ name, version, license }, texts), { path, digest: 'digest' }, name);
    assert.equal(supplement({ name, version: '99.0.0', license }, texts), null);
    assert.equal(supplement({ name, version, license: 'ISC' }, texts), null);
  }
});

test('notice index separates staged dependencies and normal Cargo dependencies from build-only packages', async () => {
  const { renderNotices } = await import('../packaging/notices.mjs');
  const pkg = { version: '1.2.3', license: 'MIT' };
  const report = { host: 'win32-x64', pins: { desktop: '0.3.0', piWeb: 'a', piSdk: 'b', node: 'c' },
    runtime: { npm: 'd', packages: [{ ...pkg, name: 'browser', path: 'node_modules/browser' }] },
    crates: [{ ...pkg, name: 'build-only', normal: false }, { ...pkg, name: 'linked', normal: true }] };
  const output = renderNotices(report, new Map([['hash', { labels: ['foo', 'bar'], text: 'notice body' }]]));
  assert.match(output, /browser@1.2.3 — MIT/);
  assert.match(output, /linked@1.2.3 — MIT \(Rust\)/);
  assert.doesNotMatch(output, /build-only|undefined/);
  assert.match(output, /foo\nbar\n\nnotice body/);
});

test('About reader uses plain text, filters sections and does not request notices in development', () => {
  const vm = require('node:vm');
  const ui = file => require('node:fs').readFileSync(join(__dirname, '../ui', file), 'utf8');
  const elements = {};
  for (const [, id] of ui('settings.html').matchAll(/ id="([^"]+)"/g)) {
    elements[id] = { textContent: id, addEventListener(event, fn) { this[event] = fn; } };
  }
  const { reader, filter, license, credits, notices, 'document-text': content } = elements;
  reader.showModal = () => { reader.open = true; };
  const window = { location: {}, desktopInfo: { license: 'MIT License', credits: 'Authors' } };
  const document = { getElementById: id => elements[id], querySelectorAll: () => [], addEventListener() {} };
  vm.runInNewContext(ui('settings.js'), { window, document });
  license.click();
  assert.equal(content.textContent, 'MIT License');
  credits.click();
  assert.equal(content.textContent, 'Authors');
  notices.click();
  assert.equal(window.location.href, undefined);
  assert.match(content.textContent, /Development build/);
  window.desktopInfo.runtime = {};
  notices.click();
  assert.equal(window.location.href, 'settings.html?notices');
  window.showNotices('first\n---\n<em>Second</em>');
  filter.value = 'SECOND';
  filter.input();
  assert.equal(content.textContent, '<em>Second</em>');
  assert.equal(content.innerHTML, undefined);
  filter.value = 'absent';
  filter.input();
  assert.match(content.textContent, /No matching/);
  reader.open = false;
  window.showNotices('late response');
  assert.equal(reader.open, false);
});
