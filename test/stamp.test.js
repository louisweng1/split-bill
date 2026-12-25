import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGES, stamped } from '../scripts/stamp.js';

test('網頁的版本號是最新的（不是的話請執行 npm run stamp）', () => {
  for (const page of Object.keys(PAGES)) assert.ok(readFileSync(new URL('../' + page, import.meta.url), 'utf8') === stamped(page), page);
});
