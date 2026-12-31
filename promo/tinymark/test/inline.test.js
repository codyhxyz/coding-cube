import test from 'node:test';
import assert from 'node:assert/strict';
import { renderInline } from '../src/inline.js';

test('inline: bold and italic', () => {
  assert.equal(renderInline('**a** and *b*'), '<strong>a</strong> and <em>b</em>');
});
test('inline: links', () => {
  assert.equal(renderInline('[x](/y)'), '<a href="/y">x</a>');
});
test('inline: html is escaped', () => {
  assert.equal(renderInline('<b>'), '&lt;b&gt;');
});
