const test = require('node:test');
const assert = require('node:assert/strict');
const { scripts } = require('../package.json');

for (const mode of ['dev', 'dev:local']) {
  test(`${mode} protects active sessions unless watch mode is explicit`, () => {
    const [cli, args] = scripts[mode].split(' -- ');
    assert.ok(cli.split(' ').includes('--no-watch'));
    assert.equal(args, mode === 'dev:local' ? '-- --local' : undefined);
    assert.equal(scripts[`${mode}:watch`], scripts[mode].replace(' --no-watch', ''));
  });
}
