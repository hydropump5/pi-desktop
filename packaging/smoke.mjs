// Exercise the actual Rust unpacker, then run the authenticated server test
// under the shipped executable, outside the source tree, without a system Node.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { report, verifyLegal } from './licenses.mjs';

const root = resolve(import.meta.dirname, '..');
const cache = mkdtempSync(join(tmpdir(), 'Pi Desktop smoke '));
const versions = JSON.parse(readFileSync(join(root, 'src-tauri/payload/versions.json')));
try {
  const exe = process.platform === 'win32' ? 'pi-desktop.exe' : 'pi-desktop';
  const binary = readFileSync(join(root, 'src-tauri/target/release', exe));
  assert.ok(binary.includes(Buffer.from(versions.sha256)), 'Release binary does not match this runtime. Run npm run build first.');
  execFileSync('cargo', ['test', '--locked', '--release', '--features', 'custom-protocol', 'unpack_distribution', '--', '--ignored'], {
    cwd: join(root, 'src-tauri'), stdio: 'inherit', env: { ...process.env, PI_DESKTOP_SMOKE_DIR: cache },
  });
  const runtime = join(cache, readFileSync(join(cache, 'smoke-root'), 'utf8'));
  const win = process.platform === 'win32';
  assert.ok(!existsSync(join(runtime, 'node_modules/@earendil-works/pi-coding-agent/examples/extensions/doom-overlay')),
    'The unused DOOM example must not be distributed');
  // Reconstruct from the unpacked archive, not the original staging tree.
  const inventory = report(runtime);
  const notices = 'THIRD_PARTY_NOTICES.txt';
  const generated = readFileSync(join(root, '.dist/legal', inventory.host, notices));
  assert.ok(generated.equals(readFileSync(join(root, 'src-tauri/payload', notices))),
    'Extracted runtime notices differ from the prepared payload');
  verifyLegal(binary, {
    LICENSE: readFileSync(join(root, 'LICENSE')),
    credits: readFileSync(join(root, 'packaging/licenses/credits.txt')),
    notices: generated,
  }, inventory, process.argv.includes('--release') || process.env.GITHUB_REF_TYPE === 'tag');
  console.log('Verified embedded license, credits and notices against the unpacked runtime');
  const node = join(runtime, win ? 'node/node.exe' : 'node/bin/node');
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(path|node_options|node_path|pi_desktop_source|pi_desktop_test_model|npm_.*)$/i.test(key)) delete env[key];
  }
  env.PATH = dirname(node) + (win ? `;${process.env.SystemRoot}\\System32` : ':/usr/bin:/bin');
  env.PI_DESKTOP_TEST_RUNTIME = runtime;
  const options = { cwd: runtime, env, encoding: 'utf8' };
  assert.equal(execFileSync(node, ['-p', 'process.versions.node'], options).trim(), versions.node);
  for (const [pkg, version] of [['@agegr/pi-web', versions.piWeb], ['@earendil-works/pi-coding-agent', versions.piSdk]]) {
    assert.equal(JSON.parse(readFileSync(join(runtime, 'node_modules', pkg, 'package.json'))).version, version);
  }
  execFileSync(node, ['-e', "require('node-pty'); require.resolve('next/dist/bin/next')"], options);
  execFileSync(node, ['--test', '--test-name-pattern=real Pi Web', join(root, 'tests/server.test.cjs')], { ...options, stdio: 'inherit', timeout: 90000 });
  console.log('Bundled runtime passed:', versions);
} finally {
  rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
}
