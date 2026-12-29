'use strict';
const assert = require('node:assert/strict');
global.window = {};
require('../public/js/hub-locales');
const { CafeLocales, CafeWords } = window;
const names = Object.keys(CafeLocales);
assert.deepEqual(names, require('../server/hub/core').languages);
const used = new Set();
for (const row of CafeWords) {
  assert.equal(row.length, names.length, row[0]);
  assert(
    row.every((t) => t.trim() && !/[<>]/.test(t)),
    row[0],
  );
  const key = row[0].toLowerCase();
  assert(!used.has(key), key);
  used.add(key);
}
console.log(
  'PASS',
  used.size,
  'shared terms ×',
  names.length,
  'locales; checks dictionary consistency, not site coverage',
);
