'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { accessSync, readFileSync } = require('node:fs');
const { createServer } = require('node:net');
const path = require('node:path');
const { createInterface } = require('node:readline');

const HOST = '127.0.0.1';

function launchPlan(port, checkout, env = process.env) {
  const root = checkout ? path.resolve(checkout) : path.resolve(__dirname, '../node_modules/@agegr/pi-web');
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (manifest.name !== '@agegr/pi-web') throw new Error('Expected a Pi Web checkout');
  const args = checkout
    ? [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '-H', HOST, '-p', String(port)]
    : [path.join(root, 'bin/pi-web.js'), '--no-open', '--hostname', HOST, '--port', String(port)];
  const childEnv = { ...env };
  for (const key of Object.keys(childEnv)) {
    if (/^(PI_WEB_.*|PORT|NODE_ENV|PI_DESKTOP_SOURCE)$/i.test(key)) delete childEnv[key];
  }
  Object.assign(childEnv, {
    PI_WEB_HOSTNAME: HOST, PI_WEB_NO_OPEN: '1', PI_WEB_SKIP_VERSION_CHECK: '1',
    PI_WEB_PASSWORD: randomBytes(32).toString('hex'), NEXT_TELEMETRY_DISABLED: '1',
  });
  return { args, cwd: root, env: childEnv };
}

// Never attach to another program (or another Pi Web) on the desktop port.
async function checkPort(port) {
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, HOST, () => probe.close(resolve));
  });
}

async function login(port, password) {
  const origin = `http://${HOST}:${port}`;
  const response = await fetch(`${origin}/api/web-auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ password }), redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  const token = response.headers.get('set-cookie')?.match(/^pi_web_session=([a-zA-Z0-9.]+);/)?.[1];
  if (!response.ok || !token) throw new Error(`Pi Web sign-in failed (HTTP ${response.status})`);
  return token;
}

async function start() {
  const port = Number(process.argv[2]);
  let plan;
  try {
    plan = launchPlan(port, process.env.PI_DESKTOP_SOURCE);
    accessSync(plan.args[0]);
  } catch (error) {
    process.stdout.write('SOURCE_MISSING\n');
    throw error;
  }
  await checkPort(port).catch(error => {
    if (error.code === 'EADDRINUSE') process.stdout.write('PORT_BUSY\n');
    throw error;
  });
  const child = spawn(process.execPath, plan.args, {
    cwd: plan.cwd, env: plan.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const timer = setTimeout(() => { process.stdout.write('TIMEOUT\n'); child.kill(); }, 90000);
  const stop = () => { if (child.exitCode === null) child.kill(); };
  process.stdin.once('end', stop);
  process.once('SIGTERM', stop);
  child.once('error', error => { console.error(error.message); process.exit(1); });
  child.once('exit', code => process.exit(code ?? 1));
  let started = false;
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    console.error(line);
    // Only send credentials after our child explicitly reports a successful bind.
    if (started || !/\bReady\b/.test(line)) continue;
    started = true;
    try {
      const token = await login(port, plan.env.PI_WEB_PASSWORD);
      clearTimeout(timer);
      // stdout is a private pipe to Rust. Never log the cookie or put it in a URL.
      process.stdout.write(`${token}\n`);
    } catch (error) {
      console.error(error.message);
      process.stdout.write('LOGIN_FAILED\n');
      stop();
    }
  }
}

if (require.main === module) {
  // Rust releases this gate after installing process-tree supervision.
  process.stdin.once('data', () => start().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
    process.stdin.destroy();
  }));
  process.stdin.resume();
}

module.exports = { checkPort, launchPlan, login };
