const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const root = join(__dirname, '..');

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop release manager '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

async function fixture(t) {
  const cwd = temp(t);
  const { files, versions, nextVersion } = await import('../packaging/version.mjs');
  for (const file of [...files, 'packaging/node.json']) cpSync(join(root, file), join(cwd, file));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_ALLOW_PROTOCOL: 'file' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  const run = (exe, ...args) => execFileSync(exe, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args) => run('git', ...args);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'push.followTags', 'true');
  git('add', '.');
  git('commit', '-m', 'Initial');
  git('init', '--bare', '.git/origin.git');
  git('remote', 'add', 'origin', '.git/origin.git');
  const version = versions(cwd).desktop;
  const tag = `v${nextVersion(version, 'patch')}`;
  git('tag', '-a', `v${version}`, '-m', 'Existing');
  git('push', 'origin', 'main', `refs/tags/v${version}`);
  git('tag', '-a', 'unrelated', '-m', 'Never push');
  const manager = pathToFileURL(join(root, 'packaging/release-manager.mjs')).href;
  // Run in the fixture cwd, not the real checkout. No gh calls or production remotes.
  function cli(args, answers = [], mode = '') {
    const script = `
      import { manage, checkOrigin } from ${JSON.stringify(manager)};
      import { execFileSync } from 'node:child_process';
      const answers = ${JSON.stringify(answers)}, mode = ${JSON.stringify(mode)};
      const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const client = {
        info: () => ({ full_name: 'hydropump5/pi-desktop', visibility: mode === 'public' ? 'public' : 'private', default_branch: 'main', permissions: { push: true } }),
        releases: () => [], jobs: () => [],
        runs: () => mode === 'busy' ? [{status:'queued'}] : mode === 'failed' ? [
          {id: 100, event: 'push', head_branch: '${tag}', head_sha: 'wrong', status: 'completed', conclusion: 'failure'},
          {id: 101, event: 'push', head_branch: '${tag}', head_sha: head(), status: 'completed', conclusion: 'failure'}
        ] : [],
        retry: id => console.log('RETRIED ' + id),
      };
      await manage(${JSON.stringify(args)}, {
        origin: mode === 'origin' ? checkOrigin : () => {}, client,
        ask: async () => answers.shift() ?? '',
        check: () => { if (mode === 'fail') throw Error('Checks failed'); }
      });`;
    return run(process.execPath, '--input-type=module', '-e', script);
  }
  return { cwd, git, cli, tag, version };
}

test('preflight rejects wrong origins, ongoing releases and changes; preview and cancellation are read-only', async t => {
  const { git, cli, cwd, tag } = await fixture(t);
  const original = git('rev-parse', 'HEAD');
  assert.throws(() => cli(['check'], [], 'origin'), /Expected a single/);
  assert.throws(() => cli(['patch'], ['y'], 'busy'), /already running/);
  assert.match(cli(['dry-run', 'patch']), new RegExp(tag));
  assert.match(cli([], ['1', 'n']), /Stopped without changes/);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD'), original);
  assert.equal(git('tag', '--list', tag), '');
  writeFileSync(join(cwd, 'unrelated'), 'do not commit');
  assert.throws(() => cli(['patch'], ['y']), /Commit or stash/);
  assert.equal(git('status', '--porcelain'), '?? unrelated');
});

test('public releases require a merged version-only PR and keep the explicit tag approval', async t => {
  const { cwd, git, cli, tag } = await fixture(t);
  const { bump } = await import('../packaging/version.mjs');
  const original = git('rev-parse', 'HEAD');
  assert.throws(() => cli(['patch'], ['y'], 'public'), /merged version-only PR/);
  assert.equal(git('status', '--porcelain'), '');
  bump('patch', cwd);
  git('commit', '-am', `Release ${tag}`);
  assert.throws(() => cli(['resume'], ['y'], 'public'), /merged version-only PR/);
  assert.equal(git('rev-parse', 'origin/main'), original);
  git('push', '--no-follow-tags', 'origin', 'main'); // simulate a reviewed squash merge
  assert.match(cli(['resume'], [''], 'public'), /No build started/);
  assert.equal(git('cat-file', '-t', tag), 'tag');
  assert.equal(git('ls-remote', 'origin', `refs/tags/${tag}`), '');
});

test('failed checks can resume exactly one bump; main and tag pushes require separate approvals', async t => {
  const { cwd, git, cli, tag } = await fixture(t);
  const initial = git('rev-parse', 'HEAD');
  assert.throws(() => cli(['patch'], ['y'], 'fail'), /Checks failed/);
  assert.equal(git('rev-parse', 'HEAD'), initial);
  const pkg = join(cwd, 'package.json');
  const bumped = readFileSync(pkg, 'utf8');
  writeFileSync(pkg, bumped + '\n');
  assert.throws(() => cli(['resume'], ['y']), /Unexpected changes/);
  writeFileSync(pkg, bumped);
  assert.match(cli(['resume'], ['y', 'yes']), /No build started/);
  assert.equal(git('log', '-1', '--format=%s'), `Release ${tag}`);
  const commit = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'origin/main'), commit);
  assert.equal(git('cat-file', '-t', tag), 'tag');
  assert.equal(git('ls-remote', 'origin', `refs/tags/${tag}`, 'refs/tags/unrelated'), '');
  assert.throws(() => cli(['patch']), /Current version has no remote tag/);
  assert.throws(() => cli(['resume'], ['BUILD'], 'failed'), /Release failure/);
  assert.equal(git('ls-remote', 'origin', `refs/tags/${tag}^{}`), `${commit}\trefs/tags/${tag}^{}`);
  assert.equal(git('ls-remote', 'origin', 'refs/tags/unrelated'), '');
  assert.match(cli(['resume'], ['RETRY'], 'failed'), /RETRIED 101/);
  assert.equal(git('rev-parse', 'HEAD'), commit);
  assert.equal(git('status', '--porcelain'), '');
});

test('fresh wizard pushes only the checked version commit; paused resume rejects a replaced local tag', async t => {
  const { cli, git, tag, cwd, version } = await fixture(t);
  const { versions } = await import('../packaging/version.mjs');
  const initial = versions(cwd);
  assert.match(cli([], ['1', 'y', '']), /No build started/);
  assert.deepEqual(versions(cwd), { ...initial, desktop: tag.slice(1) });
  assert.equal(git('log', '-1', '--format=%s', 'origin/main'), `Release ${tag}`);
  assert.equal(git('ls-remote', 'origin', `refs/tags/${tag}`), '');
  git('tag', '-d', tag);
  git('tag', '-a', tag, `refs/tags/v${version}^{}`, '-m', 'Stale target');
  assert.throws(() => cli(['resume'], ['BUILD']), /annotated tag directly on HEAD/);
  assert.equal(git('ls-remote', 'origin', `refs/tags/${tag}`), '');
});

test('legacy downloads verify all four assets, cache, checksums and expected names', async t => {
  const { downloadVerified, verifyProvenance, repo } = await import('../packaging/release-client.mjs');
  const { packageNames } = await import('../packaging/artifacts.mjs');
  const base = temp(t);
  const tag = 'v0.5.0';
  const names = packageNames('0.5.0');
  const hash = data => createHash('sha256').update(data).digest('hex');
  const content = Object.fromEntries(names.map(name => [name, `example ${name}`]));
  const sums = names.map(name => `${hash(content[name])}  ${name}\n`).join('');
  const release = () => ({ tag_name: tag, assets: Object.entries(content).map(([name, data]) => ({
    name, state: 'uploaded', size: Buffer.byteLength(data), digest: `sha256:${hash(data)}`,
  })) });
  let count = 0;
  const client = { download: (_, dir) => {
    count++;
    for (const [name, data] of Object.entries(content)) writeFileSync(join(dir, name), data);
  } };
  content['SHA256SUMS.txt'] = sums.replace(names[0], '../other');
  await assert.rejects(downloadVerified(release(), client, base), /Incorrect SHA256SUMS/);
  assert.deepEqual(readdirSync(base), []);
  content['SHA256SUMS.txt'] = sums;
  const invalid = release();
  invalid.assets[0].name = '../other';
  await assert.rejects(downloadVerified(invalid, client, base), /Unexpected release asset set/);
  const dir = await downloadVerified(release(), client, base);
  assert.equal(await downloadVerified(release(), client, base), dir);
  const commit = 'a'.repeat(40);
  client.releases = () => [release()];
  const calls = [];
  const verify = (command, args) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args.slice(0, 2), ['attestation', 'verify']);
    assert.deepEqual(args.slice(3), ['--repo', repo, '--signer-workflow', `${repo}/.github/workflows/release.yml`,
      '--source-ref', `refs/tags/${tag}`, '--source-digest', commit, '--deny-self-hosted-runners']);
    calls.push(args[2]);
  };
  await assert.rejects(verifyProvenance(tag, 'main', client, verify, base), /reviewed commit/);
  await verifyProvenance(tag, commit, client, verify, base);
  assert.deepEqual(calls, [...names, 'SHA256SUMS.txt'].map(name => join(dir, name)));
  await assert.rejects(verifyProvenance(tag, commit, client, () => { throw Error('untrusted'); }, base), /untrusted/);
  writeFileSync(join(dir, names[1]), 'corrupt');
  await assert.rejects(downloadVerified(release(), client, base), /digest mismatch/);
  assert.ok(existsSync(join(dir, names[1])));
  assert.equal(count, 2);
});

test('new releases require a version-bound Windows signature and all five attestations', async t => {
  const { verifyProvenance } = await import('../packaging/release-client.mjs');
  const { packageNames } = await import('../packaging/artifacts.mjs');
  const base = temp(t);
  const tag = 'v1.2.3';
  const names = packageNames('1.2.3');
  const signature = `${names[0]}.sig`;
  const files = Object.fromEntries(names.map(name => [name, `test ${name}`]));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const client = {
    releases: () => [{ tag_name: tag, assets: Object.entries(files).map(([name, bytes]) => ({
      name, state: 'uploaded', size: Buffer.byteLength(bytes), digest: `sha256:${hash(bytes)}`,
    })) }],
    download: (_, dir) => {
      for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
    },
  };
  const checksums = () => names.map(n => `${hash(files[n])}  ${n}\n`).join('');
  files['SHA256SUMS.txt'] = checksums();
  const verified = [];
  let signed = '1.2.3';
  const run = (cmd, args) => {
    if (cmd === 'minisign') {
      assert.deepEqual(args.slice(0, 4), ['-V', '-H', '-Q', '-p']);
      assert.equal(readFileSync(args[4]).toString('base64'), require('../src-tauri/tauri.windows.conf.json').plugins.updater.pubkey);
      assert.equal(readFileSync(args[6], 'utf8'), 'test signature');
      assert.equal(readFileSync(args[8], 'utf8'), files[names[0]]);
      return `timestamp:123\tfile:${names[0]}\tversion:${signed}\n`;
    }
    assert.equal(cmd, 'gh');
    verified.push(args[2]);
  };
  const check = (exec = run) => verifyProvenance(tag, 'a'.repeat(40), client, exec, base);
  await assert.rejects(check(), /Unexpected release asset set/);
  files[signature] = Buffer.from('test signature').toString('base64');
  names.push(signature);
  await assert.rejects(check(), /Incorrect SHA256SUMS/);
  files['SHA256SUMS.txt'] = checksums();
  await assert.rejects(check(() => { throw Error('invalid signature'); }), /invalid signature/);
  assert.deepEqual(readdirSync(base), []);
  signed = '1.2.2';
  await assert.rejects(check(), /Wrong signed Windows installer or version/);
  assert.deepEqual(verified, []);
  signed = '1.2.3';
  await check();
  assert.deepEqual(verified, [...names, 'SHA256SUMS.txt'].map(name => join(base, tag, name)));
});
