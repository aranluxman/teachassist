import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slowMessage } from '../frontend/js/sign-in-progress.js';

test('the wait message stays quiet at first and changes only twice', () => {
  assert.equal(slowMessage(0), '');
  assert.equal(slowMessage(9), '');
  assert.match(slowMessage(10), /slow right now/);
  assert.match(slowMessage(25), /keep this page open/);
  const seen = new Set(Array.from({ length: 60 }, (_, s) => slowMessage(s)));
  assert.equal(seen.size, 3, 'screen readers announce each change, so there are few');
});
