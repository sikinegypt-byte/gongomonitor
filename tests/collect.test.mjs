import test from 'node:test';
import assert from 'node:assert/strict';
import { MUNICIPALITIES } from '../scripts/municipalities.mjs';
import { crawlInTurns, rotate } from '../scripts/crawl-remote.mjs';
import { matchKeywords, parseNoticeTableHtml } from '../scripts/parsers.mjs';
import { findPageParam, findPager, findSearchForm, judgeSearch, searchAll } from '../scripts/search.mjs';
import { findBoardLinks, findMainLinks, gradeOf, parseDamyangJson } from '../scripts/crawl.mjs';
import { decideSource, dedupeNotices } from '../scripts/status.mjs';

const today = new Date().toISOString().slice(0, 10);
const row = (title, date = today, noticeNo = '') => ({ title, date, noticeNo, url: `u/${title}` });

test('matchKeywords normalizes full-width characters and spaces', () => {
  assert.deepEqual(matchKeywords('ＡＢＣ 도시 계획 공고', ['abc', '도시계획']), ['abc', '도시계획']);
});

test('parseNoticeTableHtml selects title column in headerless table', () => {
  const tr = (id, t) => `<tr><td onclick="searchDetail('${id}')">30059</td>
    <td onclick="searchDetail('${id}')">AA시 공고 제2026-518호</td>
    <td onclick="searchDetail('${id}')">${t}</td><td>행정과</td><td>2026-12-25</td></tr>`;
  const items = parseNoticeTableHtml(`<table>${tr(58348, '지원사업 공모 계획 공고')}${tr(58349, '도로명주소 부여 고시')}${tr(58350, '공원 조성계획 열람공고')}</table>`, {
    mode: 'saeol', host: 'h', baseUrl: 'https://h/',
  });
  assert.ok(items.some((i) => i.title === '도로명주소 부여 고시'));
  assert.ok(items.every((i) => !/^\d+$/.test(i.title)));
});

test('judgeSearch detects ignored queries and matched results', () => {
  const list = [row('가 공고'), row('도시계획 도로 공고'), row('나 공고'), row('다 공고...')];
  assert.equal(judgeSearch(list, list, '도시계획').verdict, 'ignored');
  assert.equal(judgeSearch([row('생산문서')], list, '공원조성').verdict, 'empty');
  const hit = judgeSearch([row('도시계획 변경'), row('의견청취 공고[도로 개설 가나...')], list, '도시계획');
  assert.equal(hit.verdict, 'ok');
  assert.deepEqual(hit.items[1].viaKeywords, ['도시계획']);
});

test('searchAll verifies search functionality with control word when zero hits', async () => {
  assert.equal((await searchAll(async () => [], ['도시계획'], [])).ok, false);
  const real = await searchAll(async (w) => (w === '공고' ? [row('가 공고')] : []), ['도시계획'], []);
  assert.equal(real.ok, true);
  const broken = await searchAll(async () => { throw new Error('HTTP 500'); }, ['도시계획'], []);
  assert.equal(broken.ok, false);
});

test('findSearchForm locates board search form and title filter', () => {
  const f = findSearchForm(`<form action="/search/search.do"><input name="kw" type="text"></form>
    <form action="?" method="post"><select name="skey"><option value="content">내용</option><option value="title">제목</option></select>
    <input type="hidden" name="menu" value="3"><input type="text" name="sval" title="검색어"></form>`, 'https://a.kr/b.html');
  assert.equal(f.field, 'sval');
  assert.equal(f.method, 'POST');
  assert.deepEqual(f.params, [['menu', '3'], ['skey', 'title']]);
});

test('findPager generates paged URLs', () => {
  const h = "<a href='?a=1&amp;GotoPage=2'>2</a>";
  assert.equal(findPageParam(h), 'GotoPage');
  assert.equal(findPager(h, 'https://a.kr/b')(3), 'https://a.kr/b?a=1&GotoPage=3');
});

test('findBoardLinks prioritizes gosi/gonggo board links', () => {
  const links = findBoardLinks('<a href="/x">분묘개장공고</a><a href="/y">일반공고</a><a href="/z">고시/공고</a>', 'https://a.kr/');
  assert.deepEqual(links, ['https://a.kr/z', 'https://a.kr/y']);
});

test('gradeOf classifies stale, partial, and ok statuses', () => {
  assert.equal(gradeOf({ items: [row('가', '2020-11-02')], search: { ok: true } }), 'stale');
  assert.equal(gradeOf({ items: [row('가')], search: { ok: false } }), 'partial');
  assert.equal(gradeOf({ items: [row('가')], search: { ok: true } }), 'ok');
});

test('decideSource classifies fallback and recency correctly', () => {
  const muni = { id: 'a', name: 'AA시', region: '충남', homepage: 'https://a.kr' };
  const now = Date.now();
  const failed = { id: 'a', status: 'error', error: 'x' };
  const pick = (o) => decideSource({ muni, current: failed, matchedCount: 0, eumCount: 0, nowMs: now, ...o }).status;
  assert.equal(pick({ eumCount: 5 }), 'eum');
  assert.equal(pick({}), 'error');
  const prev = (h) => ({ status: 'ok', searchChecked: true, endpoint: 'https://a.kr', lastOkAt: new Date(now - h * 3600e3).toISOString() });
  assert.equal(pick({ prev: prev(1) }), 'ok');
  assert.equal(pick({ prev: prev(20) }), 'error');
  assert.equal(pick({ prev: { ...prev(1), searchChecked: undefined } }), 'error');
});

test('dedupeNotices merges truncated duplicates while keeping distinct noticeNos', () => {
  const n = (id, title, noticeNo, firstSeenAt) => ({ id, title, noticeNo, firstSeenAt, municipalityId: 'a', date: today, url: id, matchedKeywords: [] });
  const out = dedupeNotices([
    n('1', '도시계획시설 도로 개설 열람...', 'AA시 공고 제2026-1호', '2026-01-01'),
    n('2', '도시계획시설 도로 개설 열람공고', '', '2026-01-02'),
    n('3', '도시계획시설 도로 개설 열람공고', 'AA시 공고 제2026-2호', '2026-01-02'),
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, '1');
  assert.equal(out[0].title, '도시계획시설 도로 개설 열람공고');
});

test('findMainLinks locates main municipal portal URL', () => {
  const html = '<a href="https://tour.a.go.kr/tour/index.do">관광</a><a href="https://www.a.go.kr/www/index.do">시청</a><a href="https://b.kr/index.do">x</a>';
  assert.deepEqual(findMainLinks(html, 'https://intro.a.go.kr/'), ['https://www.a.go.kr/www/index.do']);
});

test('parseDamyangJson parses JSON list payload', () => {
  const [n] = parseDamyangJson(JSON.stringify({ RSLT_DATA: { searchList: { dataMap: [
    { col0: '1', col2: 'AA군 공고 제2026-1호', col3: '군계획시설 열람공고', col4: '경제과', col5: '2026.12.24' },
  ] } } }));
  assert.equal(n.title, '군계획시설 열람공고');
  assert.equal(n.date, '2026-12-24');
});

test('기관 이름만 줄여 적은 같은 공고는 하나로 합친다', () => {
  const base = { municipalityId: 'bs-gijang', date: '2026-12-21', matchedKeywords: [], url: 'https://example.kr/view?no=1' };
  const a = { ...base, id: 'a', noticeNo: '사업A 공고 제2026-2281호', title: '도로 개설공사 열람공고[소로 1호선]', firstSeenAt: '2' };
  const b = { ...base, id: 'b', noticeNo: 'AA도 사업A 공고 제2026-2281호', title: '도로 개설공사 열람공고[소로...', firstSeenAt: '1' };
  const out = dedupeNotices([a, b]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, a.title);
  assert.equal(dedupeNotices([a, { ...b, url: 'https://example.kr/view?no=2' }]).length, 2);
});

test('같은 공고를 합칠 때 첨부파일 주소보다 공고 글 주소를 남긴다', () => {
  const base = { municipalityId: 'a', date: '2026-12-24', matchedKeywords: [], title: '도로 개설공사 열람 공고' };
  const file = { ...base, id: 'x', noticeNo: '', url: 'https://a.kr/zipdownload.do?id=1', firstSeenAt: '1' };
  const page = { ...base, id: 'y', noticeNo: '사업A 공고 제2026-1호', url: 'https://a.kr/view?id=1', firstSeenAt: '2' };
  for (const list of [[file, page], [page, file]]) {
    const out = dedupeNotices(list);
    assert.equal(out.length, 1);
    assert.equal(out[0].url, page.url);
  }
});

test('두 게시판에 실린 같은 번호의 공고는 한 번만 보인다', () => {
  const make = (noticeNo, k) => ({ id: noticeNo, municipalityId: 'a', date: '2026-12-24', matchedKeywords: [], title: '도로 개설공사 열람 공고', noticeNo, url: `https://${k}.kr/view?id=1` });
  const count = (...nos) => dedupeNotices(nos.map((no, i) => make(no, `h${i}`))).length;
  assert.equal(count('BB시 농업기술센터 공고 제2026-42호', '농업기술센터 공고 제2026-42호'), 1);
  assert.equal(count('고시공고번호 : 공고 제2026-42호', 'BB시 CC구 공고 제2026-42호'), 1);
  assert.equal(count('BB시 DD동 공고 제2026-75호', 'BB시 EE동 공고 제2026-75호'), 2);
  assert.equal(count('BB시 공고 제2026-42호', 'BB시 공고 제2026-43호'), 2);
});

test('한국 서버에 나눠 맡기고, 도중에 실패해도 앞서 읽은 것은 쓴다', async () => {
  const ids = Array.from({ length: 90 }, (_, i) => `m${i}`);
  const sizes = [];
  const ok = async (part) => (sizes.push(part.length), { updatedAt: 'x', sources: part.map((id) => ({ id })), notices: [] });
  assert.equal((await crawlInTurns(ids, ok)).sources.length, 90);
  assert.deepEqual(sizes, [40, 40, 10]);
  let n = 0;
  const half = async (part) => { if (n++) throw new Error('끊김'); return ok(part); };
  assert.equal((await crawlInTurns(ids, half)).sources.length, 40);
  await assert.rejects(crawlInTurns(ids, async () => { throw new Error('끊김'); }));
});

test('국내 수집은 두 묶음씩 맡기고, 묶음이 끝날 때마다 읽은 만큼 남긴다', async () => {
  const ids = Array.from({ length: 160 }, (_, i) => `m${i}`);
  let now = 0;
  let most = 0;
  const saved = [];
  const slow = async (part) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 10));
    now--;
    return { updatedAt: 'x', sources: part.map((id) => ({ id })), notices: [] };
  };
  const got = await crawlInTurns(ids, slow, { save: async (all) => { saved.push(all.sources.length); } });
  assert.equal(most, 2);
  assert.equal(new Set(got.sources.map((s) => s.id)).size, 160);
  assert.equal(saved.length, 4);
  assert.ok(saved[0] >= 40 && saved[3] === 160);
  const late = await crawlInTurns(ids, slow, { limitMs: -1 });
  assert.equal(late.sources.length, 40);
});

test('시각마다 시작하는 자리를 옮겨도 빠지는 곳이 없다', () => {
  const ids = Array.from({ length: 90 }, (_, i) => i);
  assert.equal(rotate(ids, 1)[0], 40);
  assert.deepEqual([...rotate(ids, 500001)].sort((a, b) => a - b), ids);
  assert.deepEqual(rotate([], 3), []);
});

test('묶음표만 다르게 적은 같은 공고는 한 번만 보이고, 누리집 게시판도 함께 읽는다', () => {
  const make = (title, noticeNo, k) => ({ id: k, municipalityId: 'a', date: '2026-12-24', matchedKeywords: [], title, noticeNo, url: `https://${k}.kr/1` });
  assert.equal(dedupeNotices([make('2027년 『사업A 센터』 채용 공고', '', 'x'), make('2027년 사업A 센터 채용 공고', 'CC구 공고 제2026-1호', 'y')]).length, 1);
  const nowon = MUNICIPALITIES.find((m) => m.id === 'seoul-nowon');
  assert.ok(nowon.sources.some((s) => s.alwaysSupplement && s.url.includes('www.nowon.kr')));
});
