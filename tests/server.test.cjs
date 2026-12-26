const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('node:net');
const { checkPort, launchPlan } = require('../runtime/server.cjs');

const root = join(__dirname, '..');

test('pinned runtime forces local access and uses fresh credentials', () => {
  const plan = launchPlan(30142, null, { PI_WEB_HOSTNAME: '0.0.0.0', PI_WEB_ALLOWED_HOSTS: 'example.org', PI_WEB_PASSWORD: 'existing', PI_CODING_AGENT_DIR: 'test' });
  assert.equal(plan.env.PI_WEB_HOSTNAME, '127.0.0.1');
  assert.equal(plan.env.PI_WEB_ALLOWED_HOSTS, undefined);
  assert.equal(plan.env.PI_CODING_AGENT_DIR, 'test');
  assert.match(plan.env.PI_WEB_PASSWORD, /^[0-9a-f]{64}$/);
  assert.notEqual(plan.env.PI_WEB_PASSWORD, launchPlan(30142).env.PI_WEB_PASSWORD);
  assert.ok(plan.args.includes('--no-open'));
});

test('checkout uses Next dev; unrelated packages are rejected', () => {
  const source = join(root, 'node_modules/@agegr/pi-web');
  const plan = launchPlan(30142, source);
  assert.equal(plan.cwd, source);
  assert.deepEqual(plan.args.slice(1), ['dev', '-H', '127.0.0.1', '-p', '30142']);
  assert.throws(() => launchPlan(30142, root), /Pi Web checkout/);
});

test('occupied port is rejected', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  await assert.rejects(checkPort(server.address().port), { code: 'EADDRINUSE' });
  assert.equal(startupFailure(server.address().port), 'PORT_BUSY');
});

function startupFailure(port, checkout = '') {
  const result = spawnSync(process.execPath, [join(root, 'runtime/server.cjs'), String(port)], {
    env: { ...process.env, PI_DESKTOP_SOURCE: checkout },
    input: 'start\n', encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  return result.stdout.trim();
}

test('invalid source gives the window a safe diagnostic code', () => {
  assert.equal(startupFailure(30142, root), 'SOURCE_MISSING');
});

async function startServer(t, prepare = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-desktop-'));
  let child;
  let exited;
  t.after(async () => {
    child?.stdin.end();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  prepare(dir);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const runtime = process.env.PI_DESKTOP_TEST_RUNTIME || root;
  child = spawn(process.execPath, [join(runtime, 'runtime/server.cjs'), String(port)], {
    cwd: runtime,
    env: { ...process.env, PI_CODING_AGENT_DIR: dir, PI_DESKTOP_SOURCE: '' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  exited = once(child, 'exit');
  child.stdin.write('start\n');
  const token = await Promise.race([
    once(child.stdout, 'data').then(([data]) => data.toString().trim()),
    exited.then(() => { throw new Error('Runtime exited before sign-in'); }),
  ]);
  assert.ok(token.startsWith('v1.'), 'Supervisor did not return a session');
  const cookie = `pi_web_session=${token}`;
  const request = (path, body, opts = {}) => fetch(`${url}/api/${path}`, {
    method: body ? 'POST' : 'GET', headers: { cookie, origin: url, 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000), ...opts,
  });
  async function api(path, body, opts) {
    const res = await request(path, body, opts);
    const data = await res.json();
    assert.ok(res.ok, `${path}: ${res.status} ${data.error ?? ''}`);
    return data;
  }
  return { dir, url, cookie, request, api, child, exited };
}

test('real Pi Web starts privately, serves the UI and stops on stdin close', { timeout: 60000 }, async t => {
  // Both files must survive pruning and be writable in the extracted runtime.
  const next = join(process.env.PI_DESKTOP_TEST_RUNTIME || root, 'node_modules/@agegr/pi-web/.next');
  const manifest = () => JSON.parse(readFileSync(join(next, 'prerender-manifest.json'), 'utf8')).preview;
  const props = () => JSON.parse(readFileSync(join(next, 'server/preview-props.json'), 'utf8'));
  const before = [manifest(), props()];
  const { url, cookie, child, exited } = await startServer(t);
  const preview = manifest(), server = props();
  for (const key of ['previewModeId', 'previewModeSigningKey', 'previewModeEncryptionKey']) {
    // Boolean assertions avoid printing secret values in failure logs.
    assert.ok(typeof preview[key] === 'string' && preview[key].length > 0 && preview[key] === server[key], `Mismatched ${key}`);
    assert.ok(before.every(previous => previous[key] !== preview[key]), `Stale ${key}`);
  }
  const auth = cookie => fetch(`${url}/api/web-auth`, { headers: { cookie } }).then(r => r.json());
  assert.deepEqual(await auth(''), { enabled: true, authenticated: false });
  assert.equal((await fetch(`${url}/api/sessions`)).status, 401);
  assert.deepEqual(await auth(cookie), { enabled: true, authenticated: true });
  assert.equal((await fetch(`${url}/api/sessions`, { headers: { cookie } })).status, 200);
  const page = await fetch(url, { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/);
  child.stdin.end();
  await exited;
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(2000) }));
});

// Opt in with the exact model already loaded on localhost. Never use the user's
// profile, a default provider, or agent tools for the live prompt.
test('local LM Studio, test extension discovery and PTY round trip', {
  skip: !process.env.PI_DESKTOP_TEST_MODEL, timeout: 120000,
}, async t => {
  const modelId = process.env.PI_DESKTOP_TEST_MODEL;
  const provider = 'desktop-local-test';
  const baseUrl = 'http://127.0.0.1:1234/v1';
  const status = await fetch('http://127.0.0.1:1234/api/v1/models', { redirect: 'error' }).then(r => r.json());
  assert.ok(status.models.some(m => m.loaded_instances?.some(i => i.id === modelId)), 'Load the selected model in LM Studio first');
  const { dir, api, request } = await startServer(t, dir => {
    mkdirSync(join(dir, 'workspace'));
    mkdirSync(join(dir, 'extensions'));
    writeFileSync(join(dir, 'extensions', 'desktop-probe.ts'), `
      export default function (pi) {
        pi.registerCommand('desktop-probe', { description: 'Test discovery', handler: async () => {} });
      }
    `);
    writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { [provider]: {
      api: 'openai-completions', baseUrl, apiKey: 'local', models: [{ id: modelId, name: modelId, maxTokens: 768 }],
    } } }));
  });
  const config = { cwd: join(dir, 'workspace'), provider, modelId, type: 'ensure_session' };
  const session = await api('agent/new', config);
  const { data } = await api(`agent/${session.sessionId}`, { type: 'get_commands' });
  assert.ok(data.commands.some(c => c.name === 'desktop-probe' && c.source === 'extension'), 'missing /desktop-probe');
  const { id } = await api('terminal', { cwd: config.cwd });
  const route = `terminal/${id}`;
  try {
    await api(route, { type: 'resize', cols: 95, rows: 28 });
    const stream = await request(`${route}/events`);
    await api(route, { type: 'input', data: 'node -p "12345*67"\r' });
    let output = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      output += chunk;
      if (output.includes('827115')) break;
    }
    assert.ok(output.includes('827115'));
    t.diagnostic('PTY input, resize and output over SSE worked');
  } finally {
    await api(route, undefined, { method: 'DELETE' });
  }
  const chat = await api('agent/new', { ...config, toolNames: [] });
  assert.deepEqual(chat.model, { provider, modelId });
  await api(`agent/${chat.sessionId}`, { type: 'prompt', message: 'Reply with exactly DESKTOP_OK and nothing else.' });
  const sessions = join(dir, 'sessions');
  for (let attempt = 0; attempt < 180; attempt++) {
    await delay(500);
    const file = readdirSync(sessions, { recursive: true }).find(f => f.endsWith(`${chat.sessionId}.jsonl`));
    if (!file) continue;
    const entries = readFileSync(join(sessions, file), 'utf8').split('\n').slice(0, -1).filter(Boolean).map(JSON.parse);
    const reply = entries.find(e => e.message?.role === 'assistant')?.message;
    if (!reply) continue;
    assert.equal(reply.provider, provider);
    assert.equal(reply.stopReason, 'stop', reply.errorMessage);
    assert.ok(reply.content.some(c => c.type === 'text' && c.text.includes('DESKTOP_OK')));
    return;
  }
  assert.fail('No reply from the local model');
});
