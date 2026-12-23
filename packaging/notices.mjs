import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const targets = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'darwin-arm64': 'aarch64-apple-darwin',
};
const key = pkg => `${pkg.name}@${pkg.version}`;

// Keep the complete graph in inventory.json. Normal edges approximate shipped
// code; build dependencies and procedural macros can still generate output.
export function normalCrates(root, host) {
  const target = targets[host];
  if (!target) throw Error(`Unsupported distribution host: ${host}`);
  const tree = execFileSync('cargo', ['tree', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
    '--features', 'custom-protocol', '--target', target, '--edges', 'normal,no-proc-macro', '--prefix', 'none'],
  { cwd: root, encoding: 'utf8' });
  const ids = new Set(Array.from(tree.matchAll(/^([^\s]+) v(\S+)/gm), m => `${m[1]}@${m[2]}`));
  if (!ids.has('pi-desktop@' + JSON.parse(readFileSync(join(root, 'package.json'))).version)) throw Error('Unexpected Cargo tree');
  return ids;
}

const piPackages = new Set(['agent-core', 'ai', 'codemode', 'coding-agent', 'mcp', 'schema', 'telemetry', 'tui']
  .map(name => `@earendil-works/pi-${name}@1.10.0`));
const aws = new Set(['@aws-sdk/credential-provider-http@3.973.2', '@aws-sdk/credential-provider-login@3.973.2', '@aws-sdk/nested-clients@3.998.10']);
const credits = 'packaging/licenses/credits.txt';
const supplements = 'packaging/licenses/supplements.txt';
const verified = new Map([
  ['BSD-3-Clause', ['alloc-stdlib@0.3.0']],
  ['MIT', ['http_ece@1.2.0', 'dlopen2@0.8.2', 'webview2-com@0.39.1', 'webview2-com-sys@0.39.1',
    'block2@0.6.2', 'objc2@0.6.5', 'objc2-encode@4.1.0', 'objc2-foundation@0.3.2']],
  ['Zlib OR Apache-2.0 OR MIT', ['dispatch2@0.3.1', 'objc2-app-kit@0.3.2', 'objc2-core-foundation@0.3.2',
    'objc2-core-graphics@0.3.2', 'objc2-exception-helper@0.1.1', 'objc2-quartz-core@0.3.2', 'objc2-web-kit@0.3.2']],
  ['Apache-2.0 OR MIT', ['libappindicator-sys@0.10.0']],
  ['Apache-2.0', ['@sigstore/verify@3.1.1']],
]);

export function supplement(pkg, texts) {
  const id = key(pkg);
  let label;
  if (verified.get(pkg.license)?.includes(id)) label = supplements;
  if (piPackages.has(id) && pkg.license === 'MIT') label = 'packaging/licenses/pi-sdk-1.10.0.txt';
  if (aws.has(id) && pkg.license === 'Apache-2.0') label = 'node_modules/@aws-sdk/client-bedrock-runtime/LICENSE';
  if ((id === 'spdx-exceptions@2.5.0' && pkg.license === 'CC-BY-3.0') ||
      (id === 'spdx-license-ids@3.0.23' && pkg.license === 'CC0-1.0')) label = credits;
  if (id === 'data-uri-to-buffer@4.0.1' && pkg.license === 'MIT') label = 'node_modules/data-uri-to-buffer/README.md (License)';
  if (!label) return null;
  for (const [digest, doc] of texts) {
    if (!doc.labels.includes(label)) continue;
    if ([credits, supplements].includes(label) && !doc.text.includes(id)) return null;
    doc.labels.push(id);
    return { path: label, digest };
  }
  return null;
}

export function validateCredits(stage, pins, runtime, crates) {
  const installed = new Set(runtime.packages.map(key));
  const required = ['next@16.5.1', 'web-push@3.6.7', 'quickjs-wasi@3.6.2', 'node-pty@1.2.0-beta.15',
    '@silvia-odwyer/photon-node@0.3.4', 'caniuse-lite@1.0.30001835'];
  if (pins.node !== '24.24.0' || runtime.npm !== '11.21.3' || required.some(id => !installed.has(id)) ||
      !crates.some(p => p.normal && key(p) === 'option-ext@0.2.0')) {
    throw Error('Refresh version-specific credits and source access directions before bundling');
  }
  const embedded = readFileSync(join(import.meta.dirname, 'licenses/embedded.txt'), 'utf8');
  for (const path of ['node_modules/next/dist/compiled/@vercel/og/resvg.wasm',
    'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm']) {
    if (!runtime.assets.includes(path)) throw Error(`Missing reviewed asset: ${path}`);
    const hash = createHash('sha256').update(readFileSync(join(stage, path))).digest('hex');
    if (!embedded.includes(`${path} SHA-256: ${hash}`)) throw Error(`Refresh embedded notices for ${path}`);
  }
}

export function embeddedTexts(stage, runtime) {
  const result = [];
  const read = file => readFileSync(join(stage, 'node_modules', file), 'utf8');
  if (runtime.packages.some(p => key(p) === 'data-uri-to-buffer@4.0.1' && p.path === 'node_modules/data-uri-to-buffer')) {
    const text = read('data-uri-to-buffer/README.md').split('(The MIT License)')[1];
    if (text?.includes('Permission is hereby granted')) result.push(['node_modules/data-uri-to-buffer/README.md (License)', `(The MIT License)${text}`]);
  }
  const attribution = read('@agegr/pi-web/public/provider-icons.svg').match(/<!--([\s\S]*?)-->/)?.[1];
  if (!attribution?.includes('LobeHub')) throw Error('Check Pi Web provider icon attribution');
  result.push(['Pi Web provider icons', attribution.trim()]);
  return result;
}

export function renderNotices({ pins, host, runtime, crates }, texts) {
  const lines = [`Pi Desktop ${pins.desktop} — third-party licenses and notices`,
    `${host} · Node.js ${pins.node} · npm ${runtime.npm} · Pi Web ${pins.piWeb} · Pi SDK ${pins.piSdk}`,
    'Includes conservative attributions for embedded and optional components. See also the original notices in the runtime.',
    '\nPackages and declared licenses'];
  for (const pkg of [...runtime.packages, ...crates.filter(p => p.normal)]) lines.push(`${key(pkg)} — ${pkg.license ?? 'see upstream'}${pkg.path ? '' : ' (Rust)'}`);
  for (const { labels, text } of texts.values()) lines.push(`\n---\n${labels.join('\n')}\n\n${text.trim()}`);
  return lines.join('\n') + '\n';
}
