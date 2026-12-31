// Local, interactive only. CI owns builds and draft creation; publication is manual.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { bump, files, nextVersion, planBump, stable, versions } from './version.mjs';
import { git, tagLocal } from './tag.mjs';
import { downloadVerified, github, repo } from './release-client.mjs';

const parts = ['patch', 'minor', 'major'];
const head = () => git('rev-parse', 'HEAD');
const clean = () => !git('--no-optional-locks', 'status', '--porcelain', '--untracked-files=all');
const isTag = tag => tag.startsWith('v') && stable.test(tag.slice(1));
const localTag = tag => git('tag', '--list', tag) === tag;
const title = tag => `Release ${tag}`;

async function prompt(question) {
  assert.ok(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI, 'Run interactively in a local terminal');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

function localChecks() {
  const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });
  run(process.execPath, '--test', 'tests/*.test.cjs');
  const manifest = ['--manifest-path', 'src-tauri/Cargo.toml'];
  run('cargo', 'fmt', ...manifest, '--check');
  run('cargo', 'test', '--locked', ...manifest);
  run('cargo', 'clippy', '--locked', ...manifest, '--all-targets', '--', '-D', 'warnings');
}

export function checkOrigin() {
  const valid = [`https://github.com/${repo}`, `git@github.com:${repo}`, `ssh://git@github.com/${repo}`];
  for (const flags of [[], ['--push']]) {
    const url = git('remote', 'get-url', ...flags, '--all', 'origin');
    assert.ok(valid.includes(url.replace(/\.git$/, '')), `Expected a single github.com/${repo} origin for fetch and push`);
  }
}

function remoteRefs() {
  const refs = new Map();
  for (const line of git('ls-remote', 'origin', 'refs/heads/main', 'refs/tags/v*').split('\n')) {
    const [sha, ref] = line.trim().split('\t');
    refs.set(ref, sha);
  }
  return {
    main: refs.get('refs/heads/main'),
    tag: tag => refs.get(`refs/tags/${tag}`),
    commit: tag => refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`),
  };
}

function inspect(client) {
  const info = client.info(); // Authenticated API call; no token output.
  assert.ok(info.full_name === repo && info.default_branch === 'main' && info.permissions?.push,
    `Check gh auth status and push access to ${repo} (main)`);
  const releases = client.releases();
  const runs = client.runs();
  const refs = remoteRefs();
  const branch = git('branch', '--show-current');
  const pins = versions();
  const previous = releases.filter(r => !r.draft && !r.prerelease && isTag(r.tag_name))
    .sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
  console.log(`${repo} (${info.visibility}) · ${branch || 'detached'} @ ${head().slice(0, 10)} · latest stable ${previous?.tag_name ?? 'none'}`);
  console.log(`Desktop ${pins.desktop} · Node ${pins.node} · Pi Web ${pins.piWeb} · Pi SDK ${pins.piSdk}`);
  return { refs, releases, runs, pins, branch, previous, commit: head(), publicRepo: info.visibility === 'public' };
}

function ready(state, tag, { dirty = false, ahead = false, tagged = false } = {}) {
  assert.equal(state.branch, 'main', 'Switch to main first');
  assert.ok(dirty || clean(), 'Commit or stash local changes first');
  assert.equal(state.refs.main, ahead ? git('rev-parse', 'HEAD^') : state.commit, 'HEAD must match live origin/main');
  const active = state.runs.find(r => r.status !== 'completed');
  assert.ok(!active, `Release already running: ${active?.html_url}. Do not advance main.`);
  if (tag) {
    assert.ok(!state.refs.tag(tag) && !state.releases.some(r => r.tag_name === tag), `${tag} already exists remotely`);
    assert.ok(tagged || !localTag(tag), `${tag} already exists locally. Check release:resume.`);
  }
}

// Reproduce the exact expected diff from Git, including when resuming after a
// failed test or interrupted push. Never add, reset or commit unrelated edits.
function verifyBump(base, version) {
  const before = files.map(file => execFileSync('git', ['show', `${base}:${file}`], { encoding: 'utf8' }));
  const old = JSON.parse(before[0]).version;
  const part = parts.find(p => nextVersion(old, p) === version);
  assert.ok(part, `Expected one patch, minor or major bump from ${old}`);
  const { after } = planBump(part, before);
  const changed = git('diff', '--name-only', base, '--').split('\n');
  assert.deepEqual(changed.sort(), [...files].sort(), 'Expected only the five version files');
  assert.ok(!git('ls-files', '--others', '--exclude-standard'), 'Unexpected untracked files');
  for (const [i, file] of files.entries()) {
    assert.ok(readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === after[i].replaceAll('\r\n', '\n'), `Unexpected changes in ${file}`);
  }
}

function preview(state, part) {
  const tag = `v${nextVersion(state.pins.desktop, part)}`;
  const previous = state.previous?.tag_name;
  console.log(`\n${part}: v${state.pins.desktop} → ${tag} · Windows x64 / macOS ARM64 / Linux x64`);
  if (previous && localTag(previous) && git('rev-parse', `refs/tags/${previous}`) === state.refs.tag(previous)) {
    console.log(`Since ${previous}:\n${git('log', '--oneline', '--max-count=25', `refs/tags/${previous}..HEAD`) || '(no commits)'}`);
  }
  console.log(state.publicRepo
    ? `Squash a version-only PR as "Release ${tag}", sync main and run npm run release:resume.`
    : 'Update five files → run Node and Rust checks → commit and push main → create local tag.');
  console.log('Only typing BUILD at the final prompt pushes the tag. GitHub stages a draft; no publication.');
  ready(state, tag);
  assert.equal(planBump(part).next, tag.slice(1));
  assert.ok(state.refs.tag(`v${state.pins.desktop}`), 'Current version has no remote tag. Inspect it before bumping again; try release:resume.');
  return tag;
}

function matchingRun(runs, tag, commit) {
  return runs.find(r => r.head_branch === tag && r.head_sha === commit && r.event === 'push');
}

function printRun(client, run) {
  console.log(`${run.head_branch} · ${run.conclusion || run.status} · ${run.html_url}`);
  for (const job of client.jobs(run.id)) console.log(`  ${job.name}: ${job.conclusion || job.status}`);
}

function findRelease(client, tag) {
  const matches = client.releases().filter(r => r.tag_name === tag);
  assert.ok(matches.length === 1, `Expected one GitHub release for ${tag}; check release:status`);
  return matches[0];
}

async function download(client, tag) {
  const release = findRelease(client, tag);
  console.log(`Verifying ${tag} (${release.draft ? 'draft' : 'published'}) · ${release.html_url}`);
  const dir = await downloadVerified(release, client);
  console.log(`Verified release files and checksums: ${dir}. Run release:verify before publication.`);
}

async function follow(client, ask, tag, commit, wait = false) {
  let run = matchingRun(client.runs(), tag, commit);
  for (let n = 0; !run && wait && n < 18; n++) {
    await delay(5000);
    run = matchingRun(client.runs(), tag, commit);
  }
  assert.ok(run, `No release run found yet for ${tag} at ${commit}. Try npm run release:resume later; do not re-tag.`);
  printRun(client, run);
  if (run.status !== 'completed') {
    client.watch(run.id);
    run = client.runs().find(r => r.id === run.id);
    assert.ok(run?.status === 'completed', 'Run still active. Use npm run release:resume.');
  }
  if (run.conclusion !== 'success') {
    console.log(`Inspect logs: gh run view ${run.id} --log-failed`);
    if (run.conclusion === 'failure' && await ask('Type RETRY to rerun failed jobs, or Enter to stop: ') === 'RETRY') {
      const refs = remoteRefs();
      assert.ok(refs.main === commit && refs.commit(tag) === commit, 'Tag or main changed. Do not retry.');
      client.retry(run.id);
      console.log('Retry requested. Use npm run release:resume to follow it.');
      return;
    }
    throw new Error(`Release ${run.conclusion}. No new version was prepared.`);
  }
  await download(client, tag);
  if (await ask('Open the GitHub release for manual review? [y/N] ') === 'y') client.open(tag);
}

async function prepare(state, part, { client, ask, check, origin }) {
  const resuming = !part;
  const tag = resuming ? `v${state.pins.desktop}` : preview(state, part);
  const version = tag.slice(1);
  const committed = resuming && clean();
  const ahead = committed && state.commit !== state.refs.main;
  const base = committed ? git('rev-parse', 'HEAD^') : state.commit;
  if (resuming) {
    ready(state, tag, { dirty: !committed, ahead, tagged: committed });
    if (committed) assert.equal(git('rev-list', '--parents', '-1', 'HEAD'), `${state.commit} ${base}`, 'Not a single-parent release commit');
    if (committed) assert.equal(git('log', '-1', '--format=%s'), title(tag), 'Not a release commit');
    verifyBump(base, version);
  }
  if (!committed || ahead) {
    assert.ok(!state.publicRepo, `Public releases require a merged version-only PR titled "Release ${tag}". Sync main and run npm run release:resume.`);
    const answer = await ask(`Run checks, commit if needed, and push the ${tag} version commit to main (not the tag)? [y/N] `);
    if (answer !== 'y') return console.log('Stopped without changes.');
    if (!resuming) {
      assert.ok(clean() && head() === base && git('branch', '--show-current') === 'main', 'Working tree changed');
      assert.equal(bump(part), version);
    }
    verifyBump(base, version);
    check();
    verifyBump(base, version);
    const after = inspect(client);
    assert.equal(after.commit, state.commit, 'HEAD changed during checks');
    ready(after, tag, { dirty: !committed, ahead, tagged: committed });
    if (!committed) {
      assert.equal(git('diff', '--cached', '--name-only'), '', 'Unexpected staged changes');
      git('commit', '--only', '-m', title(tag), '--', ...files);
    }
    assert.ok(clean() && git('rev-parse', 'HEAD^') === base, 'Unexpected release commit');
    verifyBump(base, version);
    origin();
    git('push', '--no-follow-tags', 'origin', `${head()}:refs/heads/main`);
  }
  if (!localTag(tag)) tagLocal();
  const commit = head();
  const ref = `refs/tags/${tag}`;
  const annotation = git('rev-parse', ref);
  const tagHeader = git('for-each-ref', '--format=%(objecttype) %(tag) %(object)', ref);
  assert.equal(tagHeader, `tag ${tag} ${commit}`, 'Expected an annotated tag directly on HEAD');
  console.log(`${tag} at ${commit}. Three GitHub runners will consume Actions minutes. Keep main here until the draft is ready.`);
  if (await ask('Type BUILD to push the tag, or Enter to pause: ') !== 'BUILD') {
    return console.log('No build started. Continue with npm run release:resume.');
  }
  const final = inspect(client);
  ready(final, tag, { tagged: true });
  assert.ok(final.commit === commit && git('rev-parse', ref) === annotation, 'Commit or tag changed during confirmation');
  origin();
  git('push', '--no-follow-tags', 'origin', `${annotation}:${ref}`);
  console.log(`Pushed ${tag}. If interrupted use npm run release:resume, not another bump.`);
  await follow(client, ask, tag, commit, true);
}

export async function manage(args, { client = github, ask = prompt, check = localChecks, origin = checkOrigin } = {}) {
  const [command = 'wizard', option] = args;
  const targeted = ['status', 'download', 'resume'].includes(command);
  assert.ok(args.length <= 2 && (!option || (targeted ? isTag(option) : command === 'dry-run' && parts.includes(option))), 'Unexpected arguments');
  origin();
  if (command === 'history') {
    for (const release of client.releases().slice(0, 20)) console.log(`${release.tag_name} · ${release.draft ? 'draft' : release.published_at} · ${release.html_url}`);
    return;
  }
  if (targeted) {
    const tag = option ?? `v${versions().desktop}`;
    if (command === 'download') return download(client, tag);
    const commit = remoteRefs().commit(tag);
    if (command === 'status') {
      const run = matchingRun(client.runs(), tag, commit);
      if (run) printRun(client, run);
      else console.log(`${tag}: ${commit ? 'no matching workflow found' : 'not pushed'}`);
      const release = client.releases().find(r => r.tag_name === tag);
      if (release) console.log(`${release.draft ? 'Draft' : 'Published'} · ${release.assets.length} assets · ${release.html_url}`);
      return;
    }
    if (commit) return follow(client, ask, tag, commit);
    assert.equal(tag, `v${versions().desktop}`, 'Only the checked-out version can be prepared');
  }
  const state = inspect(client);
  if (command === 'resume') return prepare(state, null, { client, ask, check, origin });
  if (command === 'dry-run') {
    console.log('DRY RUN — read only');
    preview(state, option ?? 'patch');
    return;
  }
  ready(state);
  if (command === 'check') return console.log('Preflight passed. No changes.');
  let part = command;
  if (command === 'wizard') {
    parts.forEach((p, i) => console.log(`${i + 1}. ${p} → ${nextVersion(state.pins.desktop, p)}`));
    const choice = await ask('Select 1–3, or Enter to cancel: ');
    if (!choice) return;
    part = parts[Number(choice) - 1];
  }
  assert.ok(parts.includes(part), 'Choose patch, minor or major');
  return prepare(state, part, { client, ask, check, origin });
}

if (import.meta.main) {
  try { await manage(process.argv.slice(2)); }
  catch (error) {
    console.error(`Release stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
