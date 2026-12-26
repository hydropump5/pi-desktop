const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const root = join(__dirname, '..');
const files = ['package.json', 'package-lock.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json', 'packaging/node.json'];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi desktop versions '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  for (const file of files) cpSync(join(root, file), join(dir, file));
  return dir;
}

test('the install script allowance follows only the exact Pi Web pin', () => {
  const pkg = require('../package.json');
  const allowances = Object.keys(pkg.allowScripts).filter(key => key.startsWith('@agegr/pi-web@'));
  assert.deepEqual(allowances, [`@agegr/pi-web@${pkg.dependencies['@agegr/pi-web']}`]);
  assert.equal(pkg.allowScripts[allowances[0]], true);
});

test('release bumps touch only desktop fields and preserve lockfile dependencies and line endings', async t => {
  const { versions, bump } = await import('../packaging/version.mjs');
  const dir = fixture(t);
  const original = versions(dir);
  const [major, minor, patch] = original.desktop.split('.').map(Number);
  for (const [action, next] of [['patch', `${major}.${minor}.${patch + 1}`], ['minor', `${major}.${minor + 1}.0`], ['major', `${major + 1}.0.0`]]) {
    assert.equal(bump(action, dir), next);
    assert.deepEqual(versions(dir), { ...original, desktop: next });
    for (const file of files) {
      const before = readFileSync(join(root, file), 'utf8').split('\n');
      const after = readFileSync(join(dir, file), 'utf8').split('\n');
      const changes = after.filter((line, i) => line !== before[i]);
      assert.equal(changes.length, file === 'package-lock.json' ? 2 : file === 'packaging/node.json' ? 0 : 1);
      assert.equal(before.length, after.length);
      after.forEach((line, i) => assert.ok(line === before[i] || line === before[i].replace(original.desktop, next)));
    }
  }
});

test('version drift stops a bump before any file is modified', async t => {
  const { bump, versions } = await import('../packaging/version.mjs');
  const dir = fixture(t);
  versions(dir);
  const file = join(dir, 'src-tauri/Cargo.lock');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/(name = "pi-desktop"\r?\nversion = )"[^"]+"/, '$1"invalid"'));
  assert.throws(() => bump('patch', dir), /Cargo.lock/);
  for (const path of files) if (join(dir, path) !== file) assert.deepEqual(readFileSync(join(dir, path)), readFileSync(join(root, path)));
});

test('local tag helper enforces clean main, remote equality, annotation and no reuse (isolated git)', t => {
  const cwd = fixture(t);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args) => run('git', ...args);
  const create = () => run(process.execPath, join(root, 'packaging/tag.mjs'));
  git('init', '-b', 'main');
  git('config', 'user.name', 'Release test');
  git('config', 'user.email', 'test@example.invalid');
  git('add', '.');
  git('commit', '-m', 'Fixture');
  git('init', '--bare', '.git/origin.git');
  git('remote', 'add', 'origin', '.git/origin.git');
  assert.throws(create, /origin\/main/);
  git('push', 'origin', 'main');
  git('switch', '-c', 'feature');
  assert.throws(create, /Switch to main/);
  git('switch', 'main');
  writeFileSync(join(cwd, 'untracked'), 'dirty');
  assert.throws(create, /Commit or stash/);
  rmSync(join(cwd, 'untracked'));
  const tag = `v${JSON.parse(readFileSync(join(cwd, 'package.json'))).version}`;
  create();
  assert.equal(git('cat-file', '-t', tag), 'tag');
  assert.equal(git('ls-remote', '--tags', 'origin'), '');
  assert.throws(create, /already exists locally/);
  git('push', 'origin', tag);
  git('tag', '-d', tag);
  assert.throws(create, /must not exist remotely/);
});
