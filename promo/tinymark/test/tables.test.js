import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTable } from '../src/tables.js';

test('tables: header and rows', () => {
  assert.equal(renderTable('| a | b |\n|---|---|\n| 1 | 2 |'),
    '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>');
});
test('tables: right alignment', () => {
  assert.match(renderTable('| n |\n|--:|\n| 1 |'), /<td style="text-align:right">1<\/td>/);
});
test('tables: escaped pipes stay in the cell', () => {
  assert.match(renderTable('| a |\n|---|\n| x \\| y |'), /<td>x \| y<\/td>/);
});
