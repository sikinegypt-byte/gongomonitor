import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEumNotice, matchMunicipalityFromText } from '../scripts/eum-supplement.mjs';
import { encodeEucKrPercent } from '../scripts/http.mjs';
import { crawlMunicipality, makeNoticeId, saeolListPage, siblingBoard } from '../scripts/crawl.mjs';
import { isRealTitle, normalizeDate } from '../scripts/parsers.mjs';
import { addNotice, statusRank } from '../scripts/status.mjs';
import http from 'node:http';

test('토지이음 공고 주소에 검색어가 남지 않는다', () => {
  const muni = { id: 'a', name: 'AA시', region: '충남' };
  for (const w of [encodeEucKrPercent('가나다'), encodeURIComponent('가나다')]) {
    const n = makeEumNotice(muni, { title: '가', date: '2026-01-02', url: `https://www.eum.go.kr/v.jsp?seq=1&zonenm=${w}&p=2` }, [], ['가나다']);
    assert.equal(n.url, 'https://www.eum.go.kr/v.jsp?seq=1&zonenm=&p=2');
  }
});

test('토지이음 공고는 이름이 똑같은 지자체에만 붙인다', () => {
  const name = (org, no = '') => matchMunicipalityFromText(org, no)?.name;
  assert.equal(name('대구광역시 달서구'), '대구 달서구');
  assert.equal(name('경기도 남양주시'), '남양주시');
  assert.equal(name('', '강원특별자치도 고성군 고시 제2026-1호'), '강원 고성군');
  assert.equal(name('고성군'), undefined);
  assert.equal(name('서울특별시', '서울특별시 고시 제2026-1호'), '서울특별시');
  assert.equal(name('서울특별시 없는구'), undefined);
  assert.equal(name('전남광주통합특별시 광산구'), '광주 광산구');
  assert.equal(name('전남광주통합특별시'), '전남광주통합특별시');
  assert.equal(name('인천광역시 서구'), '인천 서해구(서구)');
});

test('고시인지 공고인지 없는 번호는 제목이 다르면 다른 공고로 센다', () => {
  const id = (noticeNo, title) => makeNoticeId('a', { noticeNo, title, date: '2026-01-01' });
  assert.notEqual(id('제2026-1호', '가'), id('제2026-1호', '나'));
  assert.equal(id('AA시 공고 제2026-1호', '가...'), id('AA시 공고 제2026-1호', '가나다'));
});

test('날짜가 없던 공고는 처음 본 날을 그대로 둔다', () => {
  const map = new Map();
  addNotice(map, { id: '1', date: '2026-01-01', dateUnknown: true, firstSeenAt: 'x' });
  addNotice(map, { id: '1', date: '2026-01-05', dateUnknown: true, firstSeenAt: 'y' });
  assert.deepEqual([map.get('1').date, map.get('1').firstSeenAt], ['2026-01-01', 'x']);
});

test('없는 날짜와 제목이 아닌 글은 받지 않는다', () => {
  assert.equal(normalizeDate('2026-13-45'), '');
  assert.equal(normalizeDate('20261340'), '');
  for (const t of ['', '1,234', '2026-01-02', 'AA시 공고 제2026-1호', '번호 제목 등록일', '<td class="a">', '가\uFFFD나']) {
    assert.equal(isRealTitle(t), false, t);
  }
  assert.equal(isRealTitle('AA지구 공고'), true);
});

test('검색이 끝나지 않아도 읽은 목록은 남긴다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const today = new Date().toISOString().slice(0, 10);
  const rows = [1, 2, 3].map((n) => `<tr><td>${n}</td><td><a href="/v?no=${n}">도로 개설 열람공고 ${n}</a></td><td>${today}</td></tr>`).join('');
  let asked;
  const searching = new Promise((resolve) => { asked = resolve; });
  const server = http.createServer((req, res) => {
    if (req.url.includes('sval=')) return asked();
    res.end(`<meta charset="utf-8"><form action="/list"><input type="text" name="sval" title="검색어"></form><table><tr><th>번호</th><th>제목</th><th>등록일</th></tr>${rows}</table>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/list`;
  const run = crawlMunicipality({ id: 'a', region: '충남', name: 'AA시', homepage: url, sources: [{ type: 'generic-table', url }] }, ['도로']);
  await searching;
  t.mock.timers.tick(120 * 1000);
  const { sourceStatus, notices } = await run;
  server.closeAllConnections();
  server.close();
  assert.equal(sourceStatus.status, 'partial');
  assert.equal(notices.length, 3);
});

test('원문 게시판 주소는 목록을 준 조건 그대로 적는다', () => {
  const u = new URL(saeolListPage('https://a.kr', { variant: { subCheck: 'N', listGubun: '' }, seCode: '01,04,07' }));
  assert.equal(u.searchParams.get('method'), 'selectListOfrNotAncmt');
  assert.deepEqual(['subCheck', 'list_gubun', 'not_ancmt_se_code'].map((k) => u.searchParams.get(k)), ['N', '', '01,04,07']);
});

test('고시만 담은 게시판이면 공고 게시판도 함께 읽는다', () => {
  const u = 'https://a.kr/portal/saeol/gosi/list.do?seCode=01&mid=1';
  const go = { noticeNo: 'AA시 고시 제2026-1호' };
  assert.equal(siblingBoard(u, [go]), 'https://a.kr/portal/saeol/gosi/list.do?seCode=04&mid=1');
  assert.equal(siblingBoard(u, [go, { noticeNo: 'AA시 공고 제2026-1호' }]), '');
  assert.equal(siblingBoard('https://a.kr/bbs/list.do', [go]), '');
});

test('늘 읽던 게시판에서 읽은 것을 홈페이지에서 대신 찾은 것보다 앞세운다', () => {
  const r = [{ status: 'ok' }, { status: 'ok', fallback: true }, { status: 'partial' }, { status: 'error' }].map(statusRank);
  assert.deepEqual(r, [3, 2, 1, 0]);
});

test('앞서 모은 공고 가운데 제목·게시판이 틀린 것은 이어 가지 않음', async () => {
  const { isKept } = await import('../scripts/status.mjs');
  const kept = (title, url = 'https://example.go.kr/v?n=1', more = {}) => isKept({ title, url, noticeNo: '', ...more });
  for (const t of ['뉴스 > 시정소식 > 공고/고시', '산림과', '평내동', '000-0000-0000']) assert.equal(kept(t), false, t);
  for (const t of ['최고공고', '조례 공포', '도로점용허가', '산림과 기간제 근로자 채용', '통장 위촉 결과', '도로 사업 효과']) assert.equal(kept(t), true, t);
  assert.equal(kept('분묘개장공고', 'https://www.seosan.go.kr/www/selectBbsNttView.do?key=1262&bbsNo=103&nttNo=1'), false);
  assert.equal(kept('도로 지정 공고', 'https://www.geumsan.go.kr/kr/html/a.html', { dateUnknown: true }), false);
  assert.equal(kept('도로 지정 공고', 'https://example.go.kr/a', { dateUnknown: true }), true);
});
