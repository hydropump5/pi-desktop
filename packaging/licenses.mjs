// Evidence for review, not an SPDX parser, legal opinion or publication approval.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { versions } from './version.mjs';
import { disclosedNotices, licensingBaseline } from './findings.mjs';
import { embeddedTexts, normalCrates, renderNotices, supplement, validateCredits } from './notices.mjs';

const root = resolve(import.meta.dirname, '..');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const portable = path => path.split(sep).join('/');
const legal = /^(?:licen[sc]es?|copying|copyright|notices?|third[-_ ]party[-_ ](?:notices?|licen[sc]es?))(?:[._ -]|$)/i;
const asset = /\.(?:node|wasm|wad|dll|exe|dylib|so(?:\.\d+)*|woff2?|ttf|otf)$/i;
const sdk = '@earendil-works/pi-coding-agent';
const web = '@agegr/pi-web';
const common = new Set(['MIT', 'ISC', 'Apache-2.0', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Zlib', 'BlueOak-1.0.0', 'Unlicense', 'CC0-1.0']);

export function declaration(pkg) {
  if (typeof pkg.license === 'string' && pkg.license.trim()) return pkg.license.trim();
  // Never guess AND/OR for old npm license arrays.
  if (pkg.licenses?.length === 1) return pkg.licenses[0].type ?? null;
  return null;
}

export function reviewReason(license) {
  if (!license || /UNLICENSED|NOASSERTION|SEE LICEN[SC]E/i.test(license)) return 'missing or nonstandard declaration';
  if (/GPL|MPL|EPL|CDDL|CC-BY|Artistic|PSF|Unicode|\bAND\b|\bWITH\b|\//i.test(license)) return 'review conditions, alternatives or attribution';
  if (!license.split(' OR ').every(id => common.has(id))) return 'review other license';
  return null;
}

// Only visit regular files. The staging tree can contain executable links and
// package aliases. Never follow them or read files outside the scanned tree.
function walk(dir, visit, deep = true) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const path = join(dir, entry.name);
    if (entry.isFile()) visit(path, entry.name);
    else if (entry.isDirectory() && (deep || legal.test(entry.name))) walk(path, visit);
  }
}

function collectText(texts, file, label) {
  return addText(texts, readFileSync(file), label);
}

function addText(texts, bytes, label) {
  if (!bytes.length || bytes.includes(0)) return null;
  const digest = sha(bytes);
  if (!texts.has(digest)) texts.set(digest, { labels: [], text: new TextDecoder('utf8', { fatal: true }).decode(bytes) });
  texts.get(digest).labels.push(label);
  return digest;
}

export function stagedInventory(stage, pins, texts) {
  assert.ok(lstatSync(stage).isDirectory(), 'Expected a real runtime staging directory');
  const packages = [], assets = [], documents = [];
  walk(stage, (file, name) => {
    const path = portable(relative(stage, file));
    if (asset.test(name) || name === 'spawn-helper' || path === 'node/bin/node') assets.push(path);
    if (name === 'package.json' && /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path)) {
      const pkg = json(file);
      const license = declaration(pkg);
      packages.push({ name: pkg.name, version: pkg.version, path: path.slice(0, -'/package.json'.length), license,
        review: reviewReason(license), documents: [] });
    }
    if (/\.(?:[cm]?js|ts|map|html)$/i.test(name)) return;
    if (legal.test(name) || path.split('/').slice(0, -1).some(part => /^third[-_ ]party[-_ ]notices?$/i.test(part))) {
      const digest = collectText(texts, file, path);
      if (digest) documents.push({ path, digest });
    }
  });
  for (const pkg of packages) {
    pkg.documents = documents.filter(d => portable(dirname(d.path)) === pkg.path).map(d => d.path);
  }
  for (const [name, pin] of [[web, pins.piWeb], [sdk, pins.piSdk]]) {
    const pkg = packages.find(p => p.path === `node_modules/${name}`);
    assert.ok(pkg?.name === name && pkg.version === pin, `Missing or stale staged ${name}`);
  }
  const npm = packages.find(p => ['node/node_modules/npm', 'node/lib/node_modules/npm'].includes(p.path));
  assert.ok(npm?.name === 'npm' && npm.version, 'Missing staged npm');
  const required = ['node/LICENSE', `${npm.path}/LICENSE`, `node_modules/${web}/LICENSE`];
  const missing = required.filter(path => !documents.some(d => d.path === path));
  return { packages, assets, documents, missing, npm: npm.version };
}

function cargoInventory(texts, host) {
  const normal = normalCrates(root, host);
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version=1', '--manifest-path', 'src-tauri/Cargo.toml'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const crates = [];
  for (const pkg of meta.packages) {
    if (pkg.id === meta.resolve.root) continue;
    const { name, version, license, manifest_path: manifest } = pkg;
    const included = normal.has(`${name}@${version}`);
    const dir = dirname(manifest);
    const documents = [];
    walk(dir, (file, filename) => {
      if (!legal.test(filename) && !legal.test(relative(dir, file).split(sep)[0])) return;
      const path = portable(relative(dir, file));
      const digest = included ? collectText(texts, file, `Cargo: ${name}@${version}/${path}`) : sha(readFileSync(file));
      if (digest) documents.push({ path, digest });
    }, false);
    crates.push({ name, version, license, normal: included, review: reviewReason(license), documents });
  }
  return { crates, project: meta.packages.find(p => p.id === meta.resolve.root).license };
}

export function stageProblems(runtime, lock) {
  const issues = runtime.missing.map(path => `Missing required runtime text: ${path}`);
  for (const pkg of runtime.packages) {
    if (!pkg.path.startsWith('node_modules/')) continue; // npm ships its own graph
    const entry = lock.packages[pkg.path];
    if (!entry || !pkg.version || entry.version !== pkg.version || declaration(entry) !== pkg.license) {
      issues.push(`Staged package differs from the reviewed lockfile: ${pkg.path}`);
    }
  }
  if (runtime.assets.some(p => /doom-overlay|\.wad$/i.test(p))) issues.push('Remove unused SDK game example or clear its separate redistribution rights.');
  if (runtime.packages.some(p => /LGPL/.test(p.license))) issues.push('Inspect staged LGPL components and corresponding source/relinking obligations.');
  return issues;
}

// Only these exact missing originals may warn in a non-release rehearsal. A release
// accepts only the npm records awaiting upstream, which its notes disclose.
// A resolved gap disappears automatically; other issues are never waived.
const gapId = licensingBaseline();
const disclosedIds = new Set(disclosedNotices().map(row => row.id));
export function knownGap(host, pkg) {
  return gapId(host, pkg) !== undefined;
}

export function verifyLegal(binary, documents, inventory, release) {
  assert.ok(inventory.runtime, 'Missing extracted runtime inventory');
  for (const name of ['LICENSE', 'credits', 'notices']) {
    const bytes = documents[name];
    assert.ok(bytes?.length && binary.includes(bytes), `Missing or stale embedded ${name}`);
  }
  const failures = release ? inventory.issues.filter(issue => !inventory.disclosed.includes(issue)) : inventory.unexpected;
  assert.equal(failures.length, 0, `Distribution license review failed: ${failures.join('; ')}`);
  if (release) for (const issue of inventory.disclosed) console.log(`::warning::Releasing without an original notice: ${issue}`);
}

export function report(stage, bundleDir) {
  const pins = versions(root);
  const texts = new Map();
  const host = `${process.platform}-${process.arch}`;
  const { crates, project } = cargoInventory(texts, host);
  const lock = json(join(root, 'package-lock.json'));
  const npm = Object.entries(lock.packages).filter(([path]) => path).map(([path, pkg]) => ({
    path, version: pkg.version, dev: !!pkg.dev, optional: !!pkg.optional, license: declaration(pkg), review: reviewReason(declaration(pkg)),
  }));
  const issues = [];
  const sourceLicense = declaration(json(join(root, 'package.json')));
  const licenseFile = join(root, 'LICENSE');
  if (!existsSync(licenseFile) || !lstatSync(licenseFile).isFile() || !readFileSync(licenseFile, 'utf8').trim() ||
      sourceLicense !== 'MIT' || sourceLicense !== project || declaration(lock.packages['']) !== project) {
    issues.push('Missing root LICENSE or inconsistent npm/Cargo project license declarations.');
  }
  for (const name of ['credits', `pi-sdk-${pins.piSdk}`, `pi-web-${pins.piWeb}`, 'supplements', 'embedded']) {
    const file = `packaging/licenses/${name}.txt`;
    assert.ok(lstatSync(join(root, file)).isFile() && collectText(texts, join(root, file), file), `Missing license supplement: ${file}`);
  }
  const runtime = stage ? stagedInventory(stage, pins, texts) : null;
  if (runtime) {
    issues.push(...stageProblems(runtime, lock));
    for (const [label, text] of embeddedTexts(stage, runtime)) addText(texts, Buffer.from(text), label);
    validateCredits(stage, pins, runtime, crates);
  }
  const components = [...crates.filter(p => p.normal), ...(runtime?.packages ?? [])];
  for (const pkg of components) if (!pkg.documents.length) pkg.supplement = supplement(pkg, texts);
  const missing = components.filter(p => !p.documents.length && !p.supplement);
  const missingText = missing.map(p => p.path ?? `cargo:${p.name}@${p.version}`);
  if ([...npm, ...components].some(p => !p.license)) issues.push('Undeclared component licenses require review.');
  const unexpected = [...issues];
  const disclosed = [];
  if (!runtime) issues.push('Source inventory only; scan a post-pruning runtime with --stage PATH.');
  for (const pkg of missing) {
    const id = gapId(host, pkg);
    const issue = `[${id ?? 'unexpected'}] Confirm original notice: ${pkg.name}@${pkg.version} (${pkg.license}, ${pkg.path ?? 'Cargo'})`;
    issues.push(issue);
    if (!id) unexpected.push(issue);
    if (disclosedIds.has(id)) disclosed.push(issue);
  }
  const output = join(root, '.dist/legal', runtime ? `${process.platform}-${process.arch}` : 'source');
  mkdirSync(output, { recursive: true });
  const inventory = { pins, host, project: { npm: sourceLicense, cargo: project }, npm, crates, runtime, missingText, issues, unexpected, disclosed };
  writeFileSync(join(output, 'inventory.json'), JSON.stringify(inventory, null, 2) + '\n');
  const draft = ['DRAFT — NOT CLEARED FOR DISTRIBUTION',
    'Collected candidate texts, not a complete notice file. Cargo texts use the normal host dependency tree.',
    'Review inventory.json, source access, changes, embedded dependencies, fonts and platform installers.'];
  for (const [digest, { labels, text }] of texts) draft.push(`\n--- ${digest} ---\n${labels.join('\n')}\n\n${text}`);
  writeFileSync(join(output, 'THIRD_PARTY_NOTICES.draft.txt'), draft.join('\n') + '\n');
  if (runtime) {
    const notices = renderNotices(inventory, texts);
    writeFileSync(join(output, 'THIRD_PARTY_NOTICES.txt'), notices);
    if (bundleDir) writeFileSync(join(bundleDir, 'THIRD_PARTY_NOTICES.txt'), notices);
  }
  console.log(`Evidence: ${output}\n${npm.length} npm lock entries, ${crates.length} Cargo packages, ${texts.size} distinct candidate texts`);
  if (runtime) console.log(`${runtime.packages.length} staged packages including npm ${runtime.npm}; ${runtime.assets.length} native, WASM and font candidates`);
  for (const issue of issues) console.warn(`REVIEW: ${issue}`);
  return inventory;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const sourceCheck = args.length === 1 && args[0] === '--check-source';
  const strict = args[0] === '--check';
  if (strict || sourceCheck) args.shift();
  assert.ok(!args.length || (args.length === 2 && args[0] === '--stage'), 'Usage: licenses.mjs --check-source | [--check] [--stage PATH]');
  const result = report(args.length ? resolve(args[1]) : null);
  if ((strict && result.issues.length) || (sourceCheck && result.unexpected.length)) process.exitCode = 1;
}
