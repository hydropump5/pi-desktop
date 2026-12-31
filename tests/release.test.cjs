const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const sha = 'a'.repeat(40);
const oid = 'b'.repeat(40);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// In-memory GitHub; any unexpected endpoint (including edits or publishing) fails.
async function fixture(t) {
  const { runRelease } = await import('../packaging/release.mjs');
  const { bump, versions } = await import('../packaging/version.mjs');
  const root = mkdtempSync(join(tmpdir(), 'pi-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  for (const file of ['package.json', 'package-lock.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json', 'packaging/node.json']) {
    cpSync(join(__dirname, '..', file), join(root, file));
  }
  const previous = `v${versions(root).desktop}`;
  const version = bump('patch', root);
  const tag = `v${version}`;
  const env = { GITHUB_REF_NAME: tag, GITHUB_SHA: sha, GITHUB_RUN_ID: '123', GITHUB_RUN_NUMBER: '7' };
  const repo = {
    main: sha, ref: { type: 'tag', sha: oid }, annotation: { tag, object: { type: 'commit', sha } },
    releases: [{ tag_name: previous, draft: false, published_at: '2025-01-01' }], uploads: new Map(), writes: [],
  };
  async function api(path, data, upload) {
    if (data) repo.writes.push(path);
    if (path === 'git/ref/heads/main') return { object: { sha: repo.main } };
    if (path === `git/ref/tags/${tag}`) return { object: repo.ref };
    if (path === `git/tags/${repo.ref.sha}`) return repo.annotation;
    if (path === 'releases?per_page=100&page=1') return repo.releases;
    if (path === 'releases/generate-notes') {
      assert.deepEqual(data, { target_commitish: sha, tag_name: tag, previous_tag_name: repo.releases.length ? previous : undefined });
      return { body: 'Changes since last release' };
    }
    if (path === 'releases') {
      assert.equal(data.draft, true);
      assert.equal(data.target_commitish, sha);
      assert.equal(data.tag_name, tag);
      repo.draft = { ...data, id: 42, assets: [] };
      repo.releases.push(repo.draft);
      return repo.draft;
    }
    if (path === 'releases/42') return repo.draft;
    if (upload && path.startsWith('releases/42/assets?name=')) {
      if (repo.failAt === repo.uploads.size) throw new Error('Interrupted upload');
      const name = path.split('=')[1];
      assert.ok(!repo.uploads.has(name), `Duplicate upload of ${name}`);
      const bytes = Buffer.from(await data.arrayBuffer());
      repo.uploads.set(name, bytes);
      const remote = { name, size: bytes.length, state: 'uploaded', digest: `sha256:${digest(bytes)}` };
      repo.draft.assets.push(remote);
      return remote;
    }
    assert.fail(`Unexpected API request ${path}`);
  }
  const artifacts = join(root, '.dist/artifacts');
  const folder = target => join(artifacts, `pi-desktop-${target}-7`);
  const manifest = target => join(folder(target), 'src-tauri/payload/versions.json');
  function build() {
    for (const [target, platform, suffix] of [['windows-x64', 'win32-x64', 'x64-setup.exe'], ['macos-arm64', 'darwin-arm64', 'aarch64.dmg'], ['linux-x64', 'linux-x64', 'amd64.AppImage']]) {
      const bundle = join(folder(target), 'src-tauri/target/release/bundle');
      mkdirSync(bundle, { recursive: true });
      mkdirSync(join(folder(target), 'src-tauri/payload'), { recursive: true });
      const file = Buffer.alloc(1024);
      if (platform === 'win32-x64') {
        file.write('MZ');
        // The signing job owns cryptographic verification. Simulate its two outputs.
        env.WINDOWS_SHA256 = digest(file);
        env.WINDOWS_SIGNATURE = Buffer.from('test signer output').toString('base64');
      }
      if (platform === 'darwin-arm64') file.write('koly', 512);
      if (platform === 'linux-x64') file.write('7f454c4602010100414902000000000003003e00', 'hex');
      writeFileSync(join(bundle, `Pi Desktop_${version}_${suffix}`), file);
      writeFileSync(manifest(target), JSON.stringify({ ...versions(root), target: platform, sha256: 'f'.repeat(64) }));
    }
  }
  const run = mode => runRelease(mode, { root, api, env, head: sha });
  return { repo, env, version, tag, folder, manifest, build, root, run };
}

test('main-only gate rejects development commits, stale main, lightweight tags, mismatches and published releases', async t => {
  const { repo, env, run, tag } = await fixture(t);
  assert.deepEqual(await run('validate'), { commit: sha, annotation: oid });
  env.GITHUB_SHA = 'c'.repeat(40);
  await assert.rejects(run('validate'), /Push does not match/);
  env.GITHUB_SHA = sha;
  repo.annotation.object.sha = 'c'.repeat(40);
  await assert.rejects(run('validate'), /does not point to main HEAD/);
  repo.annotation.object.sha = sha;
  repo.main = 'c'.repeat(40);
  await assert.rejects(run('validate'), /current main HEAD/);
  repo.main = sha;
  repo.ref.type = 'commit';
  await assert.rejects(run('validate'), /annotated/);
  repo.ref.type = 'tag';
  for (const invalid of ['v1.2', 'v01.2.3', `${tag}-rc.1`, 'v999.0.0']) {
    env.GITHUB_REF_NAME = invalid;
    await assert.rejects(run('validate'), /Tag must match/);
  }
  env.GITHUB_REF_NAME = tag;
  repo.releases.push({ tag_name: tag, draft: false });
  await assert.rejects(run('validate'), /already published/);
  assert.deepEqual(repo.writes, []);
});

test('incomplete jobs, duplicate installers or inconsistent payloads never write a release', async t => {
  const { repo, env, folder, manifest, build, run } = await fixture(t);
  env.EXPECTED_TAG_OBJECT = oid;
  build();
  const path = manifest('macos-arm64');
  const metadata = JSON.parse(readFileSync(path));
  for (const field of ['desktop', 'node', 'target', 'piWeb', 'piSdk', 'sha256']) {
    writeFileSync(path, JSON.stringify({ ...metadata, [field]: 'incorrect' }));
    await assert.rejects(run('draft'), /Incorrect|Invalid/);
  }
  writeFileSync(path, JSON.stringify(metadata));
  writeFileSync(join(folder('macos-arm64'), 'extra.dmg'), 'extra');
  await assert.rejects(run('draft'), /Unexpected macos-arm64 files/);
  rmSync(folder('macos-arm64'), { recursive: true });
  await assert.rejects(run('draft'), /exactly three/);
  assert.deepEqual(repo.writes, []);
});

test('draft requires the verified signature output and the identical Windows EXE', async t => {
  const { env, repo, run, build } = await fixture(t);
  env.EXPECTED_TAG_OBJECT = (await run('validate')).annotation;
  build();
  const signature = env.WINDOWS_SIGNATURE;
  delete env.WINDOWS_SIGNATURE;
  await assert.rejects(run('draft'), /Missing or oversized Windows signature/);
  env.WINDOWS_SIGNATURE = '../bad';
  await assert.rejects(run('draft'), /Invalid Windows signature encoding/);
  env.WINDOWS_SIGNATURE = signature;
  delete env.WINDOWS_SHA256;
  await assert.rejects(run('draft'), /Missing Windows signing digest/);
  env.WINDOWS_SHA256 = '0'.repeat(64);
  await assert.rejects(run('draft'), /differs from signed bytes/);
  assert.deepEqual(repo.writes, []);
});

test('a replaced annotation during the build blocks assembly even on the same commit', async t => {
  const { env, repo, run, build } = await fixture(t);
  env.EXPECTED_TAG_OBJECT = (await run('validate')).annotation;
  build();
  repo.ref.sha = 'c'.repeat(40);
  await assert.rejects(run('draft'), /Tag changed/);
  assert.deepEqual(repo.writes, []);
});

test('first release needs no old tags and provenance covers exactly the verified upload bytes', async t => {
  const { repo, env, run, build } = await fixture(t);
  repo.releases = [];
  env.EXPECTED_TAG_OBJECT = (await run('validate')).annotation;
  build();
  const result = await run('draft');
  assert.equal(result.draft, true);
  for (const name of ['client-only 0.0.1', 'proxy-agent-negotiate 1.1.0', '@npmcli/agent 4.0.2']) assert.ok(repo.draft.body.includes(`- ${name} (`), name);
  assert.equal(repo.uploads.size, 5);
  const expected = [...repo.uploads].map(([name, bytes]) => `${digest(bytes)}  ${name}\n`).join('');
  assert.equal(Buffer.from(result.subjects, 'base64').toString(), expected);
});

test('three-platform draft, interrupted upload, same-run recovery, checksums and idempotent retry', async t => {
  const { root, env, repo, run, version, build } = await fixture(t);
  env.EXPECTED_TAG_OBJECT = (await run('validate')).annotation;
  build();
  repo.failAt = 1;
  await assert.rejects(run('draft'), /Interrupted upload/);
  assert.equal(repo.draft.draft, true);
  assert.equal(repo.uploads.size, 1);
  delete repo.failAt;
  const retry = () => {
    rmSync(join(root, '.dist/release'), { recursive: true }); // fresh runner, same artifacts
    return run('draft');
  };
  const draft = await retry();
  assert.match(draft.body, /Changes since last release/);
  assert.match(draft.body, /Node.js .*Pi Web .*Pi SDK/);
  assert.match(draft.body, /Known upstream advisories[^]*parse5@7\.3\.0 \(high\): https:\/\/github\.com\/advisories\/GHSA-wp8c-jm64-5g84/);
  for (const id of ['GHSA-p9q2-3w37-w9wr', 'GHSA-69rp-mmxg-f33g', 'GHSA-x3pc-7mcg-p4r2']) {
    assert.ok(draft.body.includes(`minimatch@11.0.13 (moderate): https://github.com/advisories/${id}`));
  }
  assert.doesNotMatch(draft.body, /GHSA-3924-r96c-gp9w/);
  const names = ['windows-x64-setup.exe', 'macos-arm64.dmg', 'linux-x64.AppImage'].map(s => `Pi-Desktop_${version}_${s}`);
  const signature = `${names[0]}.sig`;
  names.push(signature);
  assert.equal(repo.uploads.get(signature).toString(), env.WINDOWS_SIGNATURE);
  assert.deepEqual([...repo.uploads.keys()], [...names, 'SHA256SUMS.txt']);
  assert.equal(repo.uploads.get('SHA256SUMS.txt').toString(), names.map(n => `${digest(repo.uploads.get(n))}  ${n}\n`).join(''));
  const count = repo.writes.length;
  await retry();
  draft.assets[0].digest = 'sha256:changed';
  await assert.rejects(retry(), /refusing to overwrite/);
  env.GITHUB_RUN_ID = '124';
  await assert.rejects(run('validate'), /another run/);
  assert.equal(repo.writes.length, count);
  assert.equal(repo.releases.length, 2);
});
