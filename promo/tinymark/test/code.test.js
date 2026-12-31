import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCode } from '../src/code.js';

test('code: fence with language', () => {
  assert.equal(renderCode('```js\nlet a = 1\n```'), '<pre><code class="language-js">let a = 1</code></pre>');
});
test('code: contents are escaped', () => {
  assert.equal(renderCode('```\n<a>\n```'), '<pre><code>&lt;a&gt;</code></pre>');
});
