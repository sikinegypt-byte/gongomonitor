import test from 'node:test';
import assert from 'node:assert/strict';
import { isAudience } from '../scripts/auth.mjs';

test('정해 둔 주소와 그 아래 경로만 받는다', () => {
  const base = 'https://a.example.app';
  assert.equal(isAudience(base, base), true);
  assert.equal(isAudience(`${base}/api/dispatch`, base), true);
  assert.equal(isAudience(`${base}/`, `${base}/`), true);
  assert.equal(isAudience('https://a.example.app.other.kr', base), false);
  assert.equal(isAudience('', base), false);
  assert.equal(isAudience(base, ''), false);
});
