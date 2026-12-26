const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const ui = name => readFileSync(join(__dirname, '..', 'ui', name), 'utf8');

test('Settings checks without opening GitHub and distinguishes cached results from errors', () => {
  const elements = {};
  for (const [, id] of ui('settings.html').matchAll(/ id="([^"]+)"/g)) {
    elements[id] = { addEventListener(event, fn) { this[event] = fn; } };
  }
  const document = { getElementById: id => elements[id], querySelectorAll: () => [], addEventListener() {} };
  const window = { location: {}, desktopInfo: { version: '0.4.0', platform: 'Windows x64', repo: 'https://github.com/hydropump5/pi-desktop' } };
  vm.runInNewContext(ui('settings.js'), { window, document });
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
