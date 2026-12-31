// Downloaded artifacts are data only. Never execute or unpack a build in the write job.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, mkdirSync, openSync, readFileSync, readdirSync, readSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const targets = [
  ['windows-x64', 'win32-x64', 'x64-setup.exe', '-setup.exe'],
  ['macos-arm64', 'darwin-arm64', 'aarch64.dmg', '.dmg'],
  ['linux-x64', 'linux-x64', 'amd64.AppImage', '.AppImage'],
];

export function packageNames(version) {
  return targets.map(([target, , , extension]) => `Pi-Desktop_${version}_${target}${extension}`);
}

// Only these published releases predate updater signing. Never infer policy from
// the files present in a draft: a missing signature must not select legacy mode.
export function requiresWindowsSignature(version) {
  return !['0.4.0', '0.5.0'].includes(version);
}

export function checksummedNames(version) {
  const names = packageNames(version);
  if (requiresWindowsSignature(version)) names.push(`${names[0]}.sig`);
  return names;
}

export function decodeSignature(text) {
  assert.ok(typeof text === 'string' && text.length > 0 && text.length <= 16 * 1024, 'Missing or oversized Windows signature');
  const bytes = Buffer.from(text, 'base64');
  assert.equal(bytes.toString('base64'), text, 'Invalid Windows signature encoding');
  return bytes;
}

function checkFormat(path, target) {
  const size = statSync(path).size;
  assert.ok(size >= 512, `Truncated ${target} artifact`);
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(20);
    readSync(fd, header, 0, header.length, target === 'macos-arm64' ? size - 512 : 0);
    if (target === 'windows-x64') assert.equal(header.toString('ascii', 0, 2), 'MZ', 'Invalid installer');
    if (target === 'macos-arm64') assert.equal(header.toString('ascii', 0, 4), 'koly', 'Invalid DMG');
    if (target === 'linux-x64') {
      assert.equal(header.toString('hex', 0, 6), '7f454c460201', 'Expected 64-bit Linux ELF');
      assert.equal(header.toString('hex', 8, 11), '414902', 'Expected a type 2 AppImage');
      assert.equal(header.readUInt16LE(18), 62, 'Expected x86-64 AppImage');
    }
  } finally {
    closeSync(fd);
  }
}

export async function asset(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { path, name: basename(path), size: statSync(path).size, sha256: hash.digest('hex') };
}

export async function assemble(input, output, runNumber, pins, signing) {
  const folder = target => `pi-desktop-${target}-${runNumber}`;
  assert.deepEqual(readdirSync(input).sort(), targets.map(([target]) => folder(target)).sort(), 'Expected exactly three artifacts from this run');
  const names = packageNames(pins.desktop);
  const packages = targets.map(([target, platform, suffix], index) => {
    const dir = join(input, folder(target));
    // upload-artifact's common ancestor can vary by platform.
    const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
    assert.ok(entries.every(e => e.isDirectory() || e.isFile()), 'Unexpected link in artifact');
    const files = entries.filter(e => e.isFile());
    const original = `Pi Desktop_${pins.desktop}_${suffix}`;
    assert.deepEqual(files.map(e => e.name).sort(), [original, 'versions.json'], `Unexpected ${target} files`);
    const path = name => join(files.find(e => e.name === name).parentPath, name);
    const { sha256, ...metadata } = JSON.parse(readFileSync(path('versions.json'), 'utf8'));
    assert.match(sha256, /^[a-f0-9]{64}$/, `Invalid ${target} payload digest`);
    assert.deepEqual(metadata, { ...pins, target: platform }, `Incorrect ${target} runtime`);
    checkFormat(path(original), target);
    return { source: path(original), name: names[index] };
  });

  // Manual distribution rehearsals have no signing job. Drafts always supply
  // a signing result, and must match the exact EXE the isolated job verified.
  if (signing) {
    decodeSignature(signing.signature);
    assert.match(signing.sha256 ?? '', /^[0-9a-f]{64}$/, 'Missing Windows signing digest');
  }
  mkdirSync(output); // Never mix in files from an earlier attempt.
  const assets = [];
  for (const { source, name } of packages) {
    const destination = join(output, name);
    copyFileSync(source, destination);
    assets.push(await asset(destination));
  }
  if (signing) {
    assert.equal(assets[0].sha256, signing.sha256, 'Windows installer differs from signed bytes');
    const signature = `${assets[0].path}.sig`;
    writeFileSync(signature, signing.signature);
    assets.push(await asset(signature));
  }
  const checksums = join(output, 'SHA256SUMS.txt');
  writeFileSync(checksums, assets.map(a => `${a.sha256}  ${a.name}\n`).join(''));
  assets.push(await asset(checksums));
  return assets;
}
