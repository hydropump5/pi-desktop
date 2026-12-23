// No npm install or cargo update: edit only the desktop's six version fields.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const files = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock'];
const cargoVersion = /^(?:\[package\]|\[\[package\]\])\r?\nname = "pi-desktop"\r?\nversion = "([^"]+)"\r?$/gm;

function read(root) {
  return files.map(file => readFileSync(join(root, file), 'utf8'));
}

function validate(text) {
  const [pkg, lock, tauri] = text.slice(0, 3).map(s => JSON.parse(s));
  const desktop = pkg.version;
  assert.match(desktop, stable, 'Expected a stable X.Y.Z desktop version');
  assert.equal(lock.version, desktop, 'package-lock.json version mismatch');
  assert.equal(lock.packages[''].version, desktop, 'package-lock.json root package mismatch');
  assert.equal(tauri.version, desktop, 'Tauri version mismatch');
  for (const i of [3, 4]) {
    const found = Array.from(text[i].matchAll(cargoVersion), match => match[1]);
    assert.deepEqual(found, [desktop], `${files[i]}: expected one pi-desktop ${desktop} entry`);
  }
  const piWeb = pkg.dependencies['@agegr/pi-web'];
  const web = lock.packages['node_modules/@agegr/pi-web'];
  const piSdk = lock.packages['node_modules/@earendil-works/pi-coding-agent'].version;
  assert.match(piWeb, stable, 'Invalid Pi Web pin');
  assert.match(piSdk, stable, 'Invalid Pi SDK pin');
  assert.equal(lock.packages[''].dependencies['@agegr/pi-web'], piWeb, 'Pi Web root pin mismatch');
  assert.equal(web.version, piWeb, 'Pi Web must be pinned exactly');
  assert.equal(web.dependencies['@earendil-works/pi-coding-agent'], piSdk, 'Pi SDK pin mismatch');
  return { desktop, piWeb, piSdk };
}

export function versions(root = process.cwd()) {
  const pin = JSON.parse(readFileSync(join(root, 'packaging/node.json'), 'utf8'));
  assert.match(pin.version, stable, 'Invalid Node pin');
  return { ...validate(read(root)), node: pin.version };
}

export function nextVersion(desktop, part) {
  const index = ['major', 'minor', 'patch'].indexOf(part);
  assert.ok(index >= 0, 'Expected check, patch, minor or major');
  const numbers = desktop.split('.').map(BigInt);
  numbers[index]++;
  numbers.fill(0n, index + 1);
  return numbers.join('.');
}

export function planBump(part, before = read(process.cwd())) {
  const { desktop } = validate(before);
  const next = nextVersion(desktop, part);
  const after = before.map((text, i) => {
    if (i >= 3) return text.replace(cargoVersion, match => match.replace(`"${desktop}"`, `"${next}"`));
    const data = JSON.parse(text);
    data.version = next;
    if (i === 1) data.packages[''].version = next;
    // Preserve line endings, inline objects and all dependency fields verbatim.
    const updated = text.replace(/^(  "version": "|      "name": "pi-desktop",\r?\n      "version": ")[^"]+/gm,
      (_, prefix) => prefix + next);
    assert.deepEqual(JSON.parse(updated), data, `Unexpected ${files[i]} layout`);
    return updated;
  });
  assert.equal(validate(after).desktop, next);
  return { next, after };
}

export function bump(part, root = process.cwd()) {
  const before = read(root);
  const { next, after } = planBump(part, before);
  // Validate every edit before writing; restore earlier files on an I/O error.
  let i = 0;
  try {
    for (; i < files.length; i++) writeFileSync(join(root, files[i]), after[i]);
  } catch (error) {
    while (i > 0) { i--; writeFileSync(join(root, files[i]), before[i]); }
    throw error;
  }
  return next;
}

if (import.meta.main) {
  const action = process.argv[2];
  if (action !== 'check') bump(action);
  console.log(versions());
}
