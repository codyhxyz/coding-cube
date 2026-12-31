import test from 'node:test';
import assert from 'node:assert/strict';
import { renderList } from '../src/lists.js';

test('lists: flat', () => {
  assert.equal(renderList('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
});
test('lists: nested by indent', () => {
  assert.equal(renderList('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
});
test('lists: ordered start', () => {
  assert.equal(renderList('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
});
