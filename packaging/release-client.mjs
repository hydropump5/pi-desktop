// The local manager uses the operator's gh login, never the workflow token.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { asset, packageNames } from './artifacts.mjs';
import { stable } from './version.mjs';

export const repo = 'hydropump5/pi-desktop';
const gh = (...args) => execFileSync('gh', [...args, '--repo', `github.com/${repo}`], { stdio: 'inherit' });
function api(path = '', pages = false) {
  const args = ['api', '--hostname', 'github.com', `repos/${repo}${path}`];
  if (pages) args.push('--paginate', '--slurp');
  const result = JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  return pages ? result.flat() : result;
}

export const github = {
  info: () => api(),
  releases: () => api('/releases?per_page=100', true),
  runs: () => api('/actions/workflows/release.yml/runs?event=push&per_page=100').workflow_runs,
  jobs: id => api(`/actions/runs/${id}/jobs`).jobs,
  watch: id => gh('run', 'watch', String(id), '--compact', '--interval', '12'),
  retry: id => gh('run', 'rerun', String(id), '--failed'),
  download: (tag, dir) => gh('release', 'download', tag, '--dir', dir),
  open: tag => gh('release', 'view', tag, '--web'),
};

// Only paths derived from our own package naming convention are accepted. Verify
// the release metadata as well as the checksum file; never run downloaded files.
export async function downloadVerified(release, client = github, base = '.dist/releases') {
  const tag = release.tag_name;
  assert.ok(tag.startsWith('v') && stable.test(tag.slice(1)), 'Expected vX.Y.Z');
  const packages = packageNames(tag.slice(1));
  const expected = [...packages, 'SHA256SUMS.txt'].sort();
  assert.deepEqual(release.assets.map(a => a.name).sort(), expected, `Expected three packages and SHA256SUMS.txt for ${tag}`);
  const dir = join(base, tag);
  mkdirSync(base, { recursive: true });
  const cached = existsSync(dir);
  const work = cached ? dir : mkdtempSync(join(base, `.${tag}-`));
  try {
    if (!cached) client.download(tag, work);
    assert.ok(lstatSync(work).isDirectory(), `Invalid directory: ${work}`);
    assert.deepEqual(readdirSync(work).sort(), expected, `Unexpected files in ${work}`);
    const hashes = new Map();
    for (const remote of release.assets) {
      const path = join(work, remote.name);
      assert.ok(lstatSync(path).isFile(), `Not a regular file: ${path}`);
      const local = await asset(path);
      assert.ok(remote.state === 'uploaded' && local.size > 0 && local.size === remote.size && remote.digest === `sha256:${local.sha256}`,
        `GitHub size or digest mismatch: ${remote.name}`);
      hashes.set(remote.name, local.sha256);
    }
    const sums = readFileSync(join(work, 'SHA256SUMS.txt'), 'utf8').trimEnd().split(/\r?\n/);
    assert.deepEqual(sums.sort(), packages.map(name => `${hashes.get(name)}  ${name}`).sort(), 'Incorrect SHA256SUMS.txt');
    if (!cached) renameSync(work, dir);
    return dir;
  } finally {
    if (!cached) rmSync(work, { force: true, recursive: true, maxRetries: 3 });
  }
}

// The expected commit must come from the reviewed source, not the download.
export async function verifyProvenance(tag, commit, client = github, run = execFileSync, base) {
  assert.ok(tag?.startsWith('v') && stable.test(tag.slice(1)), 'Expected vX.Y.Z');
  assert.match(commit ?? '', /^[a-f0-9]{40}$/, 'Expected the reviewed commit SHA');
  const matches = client.releases().filter(r => r.tag_name === tag);
  assert.equal(matches.length, 1, `Expected one release for ${tag}`);
  const dir = await downloadVerified(matches[0], client, base);
  for (const name of [...packageNames(tag.slice(1)), 'SHA256SUMS.txt']) {
    run('gh', ['attestation', 'verify', join(dir, name), '--repo', repo,
      '--signer-workflow', `${repo}/.github/workflows/release.yml`,
      '--source-ref', `refs/tags/${tag}`, '--source-digest', commit,
      '--deny-self-hosted-runners'], { stdio: 'inherit' });
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 4, 'Usage: npm run release:verify -- vX.Y.Z REVIEWED_COMMIT_SHA');
  await verifyProvenance(process.argv[2], process.argv[3]);
}
