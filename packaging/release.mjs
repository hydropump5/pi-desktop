// Only the draft job has write permission. No dependency installation or builds here.
import assert from 'node:assert/strict';
import { appendFileSync, openAsBlob } from 'node:fs';
import { join } from 'node:path';
import { assemble, requiresWindowsSignature } from './artifacts.mjs';
import { securityBaseline } from './findings.mjs';
import { checkTag, git } from './tag.mjs';
import { stable, versions } from './version.mjs';
import { disclosedNotices } from './findings.mjs';

async function github(path, data, upload = false) {
  const host = upload ? 'uploads.github.com' : 'api.github.com';
  const response = await fetch(`https://${host}/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    method: data ? 'POST' : 'GET', redirect: 'error',
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json',
      'User-Agent': 'pi-desktop-release',
      'Content-Type': upload ? 'application/octet-stream' : 'application/json',
    },
    body: upload ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(upload ? 300_000 : 30_000),
  });
  if (!response.ok) throw new Error(`${path}: GitHub HTTP ${response.status}`);
  return response.json();
}

async function releases(api) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await api(`releases?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

function validateDraft(draft, marker, head) {
  assert.ok(draft.draft && draft.target_commitish === head && draft.body?.includes(marker),
    'Release already published or draft belongs to another run, commit or annotation');
}

function verifyAsset(remote, asset) {
  assert.ok(asset && remote.state === 'uploaded' && remote.size === asset.size && remote.digest === `sha256:${asset.sha256}`,
    `Unexpected or incomplete asset ${remote.name}; refusing to overwrite`);
}

async function stage(api, release, assets, marker, head) {
  // Only resume a matching draft. A retry never clobbers a previously uploaded file.
  const existing = await api(`releases/${release.id}`);
  validateDraft(existing, marker, head);
  for (const remote of existing.assets) verifyAsset(remote, assets.find(a => a.name === remote.name));
  for (const asset of assets) {
    if (existing.assets.some(a => a.name === asset.name)) continue;
    const uploaded = await api(`releases/${release.id}/assets?name=${encodeURIComponent(asset.name)}`, await openAsBlob(asset.path), true);
    assert.equal(uploaded.name, asset.name);
    verifyAsset(uploaded, asset);
  }
  const result = await api(`releases/${release.id}`);
  validateDraft(result, marker, head);
  assert.deepEqual(result.assets.map(a => a.name).sort(), assets.map(a => a.name).sort());
  for (const remote of result.assets) verifyAsset(remote, assets.find(a => a.name === remote.name));
  return result;
}

function advisories() {
  const known = securityBaseline().npm.map(item => item.split(' '));
  if (!known.length) return '';
  return `
## Known upstream advisories
These affect dependencies bundled with Pi Web and the Pi SDK. Fixes depend on upstream releases.

${known.map(([pkg, severity, id]) =>
    `- ${pkg} (${severity}): https://github.com/advisories/${id}`).join('\n')}
`;
}

function notes(pins, changes, marker) {
  return `${changes.trim()}

## Bundled runtime
Node.js ${pins.node} · Pi Web ${pins.piWeb} · Pi SDK ${pins.piSdk}
${advisories()}
## Installation
Quit Pi Desktop first. Check the downloaded package against \`SHA256SUMS.txt\`.

- Windows x64: run the per-user setup executable. WebView2 is required. The accompanying .sig is a Tauri updater signature, not a second installer or a Windows publisher signature.
- macOS Apple Silicon: open the DMG and copy Pi Desktop to Applications.
- Linux x64: mark the AppImage executable (\`chmod +x\`) and launch it.

Preview builds are not publisher-signed or notarized. No separate Node.js or Pi CLI installation is required.
${missingNotices()}
${marker}`;
}

function missingNotices() {
  const rows = disclosedNotices();
  if (!rows.length) return '';
  return `
## Third-party notices
These bundled packages declare a license, but no original copyright notice was found upstream. The app includes the license terms and a credit for each.

${rows.map(row => `- ${row.package} ${row.version} (${row.license}): https://www.npmjs.com/package/${row.package}/v/${row.version}`).join('\n')}
`;
}

export async function runRelease(mode, { api = github, env = process.env, root = process.cwd(), head = git('rev-parse', 'HEAD') } = {}) {
  assert.ok(mode === 'validate' || mode === 'draft');
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: eventSha, GITHUB_RUN_ID: run, GITHUB_RUN_NUMBER: number } = env;
  const pins = versions(root);
  assert.equal(tag, `v${pins.desktop}`, 'Tag must match the desktop version on main');
  assert.match(run, /^\d+$/);
  assert.match(number, /^\d+$/);
  assert.ok(requiresWindowsSignature(pins.desktop), 'Legacy releases cannot be restaged');
  const assets = mode === 'draft' ? await assemble(join(root, '.dist/artifacts'), join(root, '.dist/release'), number, pins, {
    sha256: env.WINDOWS_SHA256, signature: env.WINDOWS_SIGNATURE,
  }) : null;
  // Re-read both live refs after the builds, before creating or resuming a draft.
  const main = (await api('git/ref/heads/main')).object.sha;
  const ref = (await api(`git/ref/tags/${tag}`)).object;
  assert.equal(ref.type, 'tag', 'Only annotated tags are supported');
  const annotation = await api(`git/tags/${ref.sha}`);
  if (assets) assert.ok(env.EXPECTED_TAG_OBJECT, 'Missing original annotation');
  checkTag({ tag, version: pins.desktop, head, main, eventSha, ref, annotation, expectedObject: env.EXPECTED_TAG_OBJECT });
  const marker = `<!-- pi-desktop run=${run} commit=${head} tag=${ref.sha} -->`;
  const all = await releases(api);
  const matches = all.filter(r => r.tag_name === tag);
  assert.ok(matches.length <= 1, 'Multiple releases for this tag');
  let draft = matches[0];
  if (draft) validateDraft(draft, marker, head);
  if (!assets) return { commit: head, annotation: ref.sha };

  if (!draft) {
    const previous = all.filter(r => !r.draft && !r.prerelease && r.tag_name.startsWith('v') && stable.test(r.tag_name.slice(1)))
      .sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
    const params = { tag_name: tag, target_commitish: head };
    const generated = await api('releases/generate-notes', { ...params, previous_tag_name: previous?.tag_name });
    draft = await api('releases', { ...params, name: `Pi Desktop ${pins.desktop}`, draft: true, body: notes(pins, generated.body, marker) });
  }
  const verified = await stage(api, draft, assets, marker, head);
  // Subject names are local constants, not GitHub response text. Include the
  // checksum file itself and only emit after every server digest matched.
  const sums = assets.map(a => `${a.sha256}  ${a.name}\n`).join('');
  return { ...verified, subjects: Buffer.from(sums).toString('base64') };
}

if (import.meta.main) {
  const mode = process.argv[2];
  assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF_TYPE === 'tag');
  const result = await runRelease(mode);
  if (mode === 'validate') {
    appendFileSync(process.env.GITHUB_OUTPUT, `commit=${result.commit}\nannotation=${result.annotation}\n`);
    console.log(`Validated ${process.env.GITHUB_REF_NAME} at ${result.commit}`);
  } else {
    appendFileSync(process.env.GITHUB_OUTPUT, `subjects=${result.subjects}\n`);
    console.log(`Verified draft: ${result.html_url}`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Review [${result.name}](${result.html_url}) and its five assets before publishing.\n`);
  }
}
