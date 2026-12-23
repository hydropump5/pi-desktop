// Build only for the host platform: native modules must match the bundled Node.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { versions as checkVersions } from './version.mjs';
import { report } from './licenses.mjs';

const root = resolve(import.meta.dirname, '..');
const work = join(root, '.dist');
const stage = join(work, 'stage');
const output = join(root, 'src-tauri/payload');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const remove = path => rmSync(path, { force: true, recursive: true, maxRetries: 4 });
const pin = json(join(import.meta.dirname, 'node.json'));
const expected = checkVersions(root);
const win = process.platform === 'win32';
const target = `${process.platform}-${process.arch}`;
const tar = win ? join(process.env.SystemRoot, 'System32/tar.exe') : '/usr/bin/tar';
if (!pin.sha256[target]) throw new Error(`Unsupported distribution host: ${target}`);
const name = `node-v${pin.version}-${win ? 'win' : process.platform}-${process.arch}`;
const filename = name + (win ? '.zip' : '.tar.gz');
const archive = join(work, 'downloads', filename);
const nodeRoot = join(stage, 'node');
const node = join(nodeRoot, win ? 'node.exe' : 'bin/node');
const npm = join(nodeRoot, win ? '' : 'lib', 'node_modules/npm/bin/npm-cli.js');
const mods = join(stage, 'node_modules');
const web = join(mods, '@agegr/pi-web');

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

mkdirSync(dirname(archive), { recursive: true });
if (!existsSync(archive)) {
  const url = `https://nodejs.org/dist/v${pin.version}/${filename}`;
  console.log(`Downloading ${url}`);
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error(`Node download failed: ${response.status}`);
  await pipeline(response.body, createWriteStream(archive + '.part'));
  renameSync(archive + '.part', archive);
}
if (await digest(archive) !== pin.sha256[target]) {
  remove(archive);
  throw new Error(`Checksum mismatch: ${filename}. Refusing to unpack.`);
}
remove(stage);
mkdirSync(stage);
execFileSync(tar, ['-xf', archive, '-C', stage], { stdio: 'inherit' });
renameSync(join(stage, name), nodeRoot);
const actual = execFileSync(node, ['-p', "process.versions.node+' '+process.platform+'-'+process.arch"], { encoding: 'utf8' }).trim();
if (actual !== `${pin.version} ${target}`) throw new Error(`Unexpected runtime: ${actual}`);
console.log(`Verified Node ${actual}`);
for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(stage, file));
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(path|node_path|node_options|npm_config_global_ignore_file)$/i.test(key)) delete env[key];
}
env.PATH = `${dirname(node)}${win ? ';' : ':'}${process.env.PATH}`;
execFileSync(node, [npm, 'ci', '--omit=dev', '--no-audit', '--no-fund'], {
  cwd: stage, stdio: 'inherit', env,
});
for (const file of ['package.json', 'package-lock.json']) remove(join(stage, file));
const pkg = json(join(web, 'package.json'));
const sdk = json(join(mods, '@earendil-works/pi-coding-agent/package.json')).version;
if (pkg.version !== expected.piWeb || sdk !== expected.piSdk || sdk !== pkg.dependencies['@earendil-works/pi-coding-agent']) {
  throw new Error('Pi Web or SDK version does not match the pinned dependency graph');
}

// Keep npm/npx, licenses, SDK docs and the current PTY binaries. The published
// TS config would otherwise require Next's build-time SWC compiler on startup.
const ts = join(web, 'next.config.ts');
const js = join(web, 'next.config.mjs');
writeFileSync(js, stripTypeScriptTypes(readFileSync(ts, 'utf8')));
const config = (await import(pathToFileURL(js))).default;
if (!config || typeof config !== 'object') throw new Error('Unexpected Next configuration');
remove(ts);
for (const dir of readdirSync(join(mods, '@next'))) {
  if (dir.startsWith('swc-') || (config.images?.unoptimized && dir.startsWith('safe-image-optimization'))) remove(join(mods, '@next', dir));
}
if (config.images?.unoptimized) for (const dir of ['sharp', '@img']) remove(join(mods, dir));
// Exclude the unused game engine from the distribution, not the installed SDK.
remove(join(mods, '@earendil-works/pi-coding-agent/examples/extensions/doom-overlay'));
remove(join(mods, 'next/dist/docs'));
// Retain the complete pinned npm package, including docs and manual pages.
// Corepack is unrelated to running Pi Web. Keep the Node and npm licenses.
remove(join(dirname(dirname(dirname(npm))), 'corepack'));
for (const file of ['corepack', 'corepack.cmd', 'install_tools.bat']) remove(join(dirname(node), file));
const pty = join(mods, 'node-pty/prebuilds');
for (const dir of readdirSync(pty)) if (dir !== target) remove(join(pty, dir));
if (process.platform === 'darwin') chmodSync(join(pty, target, 'spawn-helper'), 0o755);
for (const entry of readdirSync(mods, { recursive: true, withFileTypes: true })) {
  if (entry.isFile() && /\.(map|pdb)$/.test(entry.name)) remove(join(entry.parentPath, entry.name));
}
mkdirSync(join(stage, 'runtime'));
copyFileSync(join(root, 'runtime/server.cjs'), join(stage, 'runtime/server.cjs'));
execFileSync(node, ['-e', "require('node-pty'); require.resolve('next/dist/bin/next')"], { cwd: stage });
mkdirSync(output, { recursive: true });
report(stage, output);
const bundle = join(output, 'runtime.tar.gz');
execFileSync(tar, ['-czf', bundle, '-C', stage, 'node', 'runtime', 'node_modules'], {
  stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' },
});
const versions = {
  ...expected, target,
  sha256: await digest(bundle),
};
writeFileSync(join(output, 'versions.json'), JSON.stringify(versions, null, 2) + '\n');
console.log(versions);
