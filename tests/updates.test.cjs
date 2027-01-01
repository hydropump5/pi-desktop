const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const ui = name => readFileSync(join(__dirname, '..', 'ui', name), 'utf8');

function settings() {
  const elements = {};
  for (const [, id] of ui('settings.html').matchAll(/ id="([^"]+)"/g)) {
    elements[id] = { addEventListener(event, fn) { this[event] = fn; } };
  }
  const document = { getElementById: id => elements[id], querySelectorAll: () => [], addEventListener() {} };
  const window = { location: {}, desktopInfo: { version: '0.4.0', platform: 'Windows x64', repo: 'https://github.com/hydropump5/pi-desktop' } };
  vm.runInNewContext(ui('settings.js'), { window, document });
  return { window, elements };
}

test('Settings checks without opening GitHub and distinguishes cached results from errors', () => {
  const { window, elements } = settings();
  const { check, automatic, status, badge, last } = elements;
  window.renderUpdates({ checking: false });
  assert.equal(status.textContent, 'Not checked yet');
  window.renderUpdates({ error: 'No public release accessible' });
  assert.equal(status.textContent, 'No public release accessible');
  assert.equal(badge.hidden, true);
  check.click();
  assert.equal(window.location.href, 'settings.html?check');
  window.renderUpdates({ checking: true });
  assert.equal(check.disabled, true);
  automatic.change({ target: { checked: true } });
  assert.equal(window.location.href, 'settings.html?enable');
  const found = { checked: 100000, available: '0.5.0', automatic: true };
  window.renderUpdates(found);
  assert.equal(automatic.checked, true);
  assert.match(status.textContent, /0\.5\.0 available/);
  assert.equal(badge.hidden, false);
  window.renderUpdates({ ...found, error: 'Offline' });
  assert.equal(status.textContent, 'Offline');
  assert.match(last.textContent, /Previously found 0\.5\.0/);
  window.renderUpdates({ checked: 200000 });
  assert.equal(badge.hidden, true);
  assert.equal(status.textContent, 'No newer release found');
});

test('Settings separates download, activity review and a native install request', () => {
  const { window, elements } = settings();
  const { check, download, discard, transfer, progress, status, releases } = elements;
  const detail = elements['transfer-detail'];
  const review = elements['review-restart'];
  const install = elements['request-install'];
  const found = { checked: 100000, available: '0.5.0' };
  const show = (state, received) => window.renderUpdates({ ...found, transfer: { state, size: 96000000, received } });
  window.renderUpdates(found);
  assert.ok(download.hidden && discard.hidden && transfer.hidden && review.hidden && elements.later.hidden && install.hidden);
  show('available');
  assert.equal(window.location.href, undefined);
  assert.ok(!download.hidden && discard.hidden && progress.hidden);
  assert.match(detail.textContent, /96\.0 MB/);
  download.click();
  assert.equal(window.location.href, 'settings.html?download');
  show('downloading', 24000000);
  assert.ok(check.disabled && download.hidden && !discard.hidden && !progress.hidden);
  assert.equal(progress.value / progress.max, 0.25);
  assert.match(detail.textContent, /25%/);
  discard.click();
  assert.equal(window.location.href, 'settings.html?discard');
  show('available');
  download.click();
  show('verifying');
  assert.ok(discard.hidden && progress.hidden && download.hidden);
  assert.match(status.textContent, /Verifying/);
  show('ready');
  assert.equal(window.location.href, 'settings.html?download');
  assert.match(status.textContent, /0\.5\.0 verified/);
  assert.ok(!discard.hidden && download.hidden && !review.hidden && !elements.later.hidden && !install.hidden);
  assert.match(ui('settings.html'), /id="later" href="settings\.html\?close"/);
  review.click();
  assert.equal(window.location.href, 'settings.html?review-restart');
  const snapshot = (reviewing, review) => window.renderUpdates({ ...found,
    transfer: { state: 'ready', size: 96000000, reviewing, review } });
  snapshot(true, 'Checking for work…');
  assert.equal(review.disabled, true);
  assert.equal(install.disabled, true);
  snapshot(false, 'A terminal is active');
  assert.equal(review.disabled, false);
  assert.equal(elements['restart-status'].textContent, 'A terminal is active');
  assert.equal(window.location.href, 'settings.html?review-restart');
  install.click();
  assert.equal(window.location.href, 'settings.html?request-install');
  window.renderUpdates({ ...found, transfer: { state: 'installing' } });
  assert.ok(check.hidden && install.hidden && review.hidden && discard.hidden && elements.later.hidden);
  window.renderUpdates({ recovery: 'The previous update did not finish.' });
  assert.equal(elements['update-recovery'].hidden, false);
  assert.match(elements['update-recovery'].textContent, /did not finish/);
  show('ready');
  discard.click();
  assert.equal(window.location.href, 'settings.html?discard');
  window.renderUpdates({ ...found, error: 'Verification failed' });
  assert.equal(status.textContent, 'Verification failed');
  assert.ok(!check.disabled && transfer.hidden && discard.hidden && download.hidden && review.hidden && elements.later.hidden);
  assert.equal(releases.href, 'https://github.com/hydropump5/pi-desktop/releases/latest');
});

test('gear announces and clears update availability', () => {
  const dot = {};
  const gear = { querySelector: () => dot, setAttribute(name, value) { this[name] = value; } };
  const window = {};
  vm.runInNewContext(ui('strip.js'), { window, document: { querySelector: () => gear } });
  window.updateBadge(true);
  assert.equal(dot.hidden, false);
  assert.match(gear['aria-label'], /Update available/);
  window.updateBadge(false);
  assert.equal(dot.hidden, true);
  assert.equal(gear['aria-label'], 'Pi Desktop Settings');
});
