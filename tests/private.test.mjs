import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hideSearchWords, maskWords, readShard, seal, unseal, writeShard } from '../scripts/private.mjs';
import { encodeEucKrPercent } from '../scripts/http.mjs';

const WORDS = ['가나다', 'aB'];

test('잠근 파일에는 검색어가 보이지 않고 같은 비밀값으로만 열린다', () => {
  const buf = seal('{"k":"가나다"}', 's1');
  assert.equal(buf.includes(Buffer.from('가나다')), false);
  assert.equal(unseal(buf, 's1'), '{"k":"가나다"}');
  assert.throws(() => unseal(buf, 's2'));
});

test('GitHub에서 비밀값이 없으면 파일을 적지 않고 멈춘다', async () => {
  const keep = { ...process.env };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shard-'));
  const file = path.join(dir, 'a.json');
  try {
    process.env.GITHUB_ACTIONS = 'true';
    delete process.env.GOSI_INGEST_SECRET;
    await assert.rejects(writeShard(file, { a: 1 }));
    await assert.rejects(fs.stat(file));
    process.env.GOSI_INGEST_SECRET = 'x';
    await writeShard(file, { a: '가나다' });
    assert.equal((await fs.readFile(file)).includes(Buffer.from('가나다')), false);
    assert.deepEqual(await readShard(file), { a: '가나다' });
  } finally {
    process.env = keep;
    await fs.rm(dir, { recursive: true });
  }
});

test('주소의 검색 칸만 비우고 나머지는 그대로 둔다', () => {
  const h = (u) => hideSearchWords(u, WORDS);
  assert.equal(h(`https://a.kr/v?no=1&q=${encodeURIComponent('가나다')}&p=2`), 'https://a.kr/v?no=1&q=&p=2');
  assert.equal(h(`https://a.kr/v?q=${encodeEucKrPercent('가나다')}#x`), 'https://a.kr/v?q=#x');
  assert.equal(h('https://a.kr/v?q=AB&id=abc123'), 'https://a.kr/v?q=&id=abc123');
  assert.equal(h('https://a.kr/v?no=1&&t=%'), 'https://a.kr/v?no=1&&t=%');
});

test('실행 기록에서 검색어를 가린다', () => {
  const s = maskWords('HTTP 403 from https://a.kr/v?q=ab&p=1 | 검색 실패(가나다)', WORDS);
  assert.equal(/가나다|=ab/i.test(s), false);
  assert.match(s, /HTTP 403 from https:\/\/a\.kr\/v\?q=&p=1/);
});
