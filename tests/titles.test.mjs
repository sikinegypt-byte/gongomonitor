import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTitle, parseNoticeTableHtml } from '../scripts/parsers.mjs';
import { addNotice } from '../scripts/status.mjs';
import { fillTitles, fullTitle, isCut } from '../scripts/titles.mjs';

test('제목에 함께 적힌 번호·날짜·부서와 새 글 표시를 뗀다', () => {
  const t = '도로 개설공사 열람 공고';
  for (const raw of [
    `${t} 고시번호 : 사업A 공고 제2026-1호 등록일 : 2026-12-24 공고기간 : 2026-12-24~2027-01-07 담당부서 : 행정과`,
    `${t} NEW`, `${t} new`, `${t} N`, `${t} 새로운글`, `${t} 새글`, `건설과 ${t} 2026-12-24`,
    `2026-12-24 | 홍길동 | ${t} ${t}`, t,
  ]) assert.equal(cleanTitle(raw), t);
  for (const same of ['통장 모집 안내(2026-12-24)', '구역 결정 공고 제2024-374호(사업A)', '사업 담당부서 변경 공고', '2027년 공모 PLAN'])
    assert.equal(cleanTitle(same), same);
});

test('잘린 제목을 상세 화면에서 채우고, 못 찾으면 그대로 둔다', async () => {
  const html = '<head><title>사업A 도로 개설공사 열람 공고 - 누리집</title></head><table><tr><th>제목</th><td>사업A 도로 개설공사 열람 공고(2차)</td></tr></table>';
  assert.equal(fullTitle(html, '사업A 도로 개설공사...'), '사업A 도로 개설공사 열람 공고(2차)');
  assert.equal(fullTitle(html, '사업B 도로 개설공사...'), '');
  const list = [
    { title: '사업A 도로 개설공사...', url: 'https://a.kr/1' },
    { title: '사업A 도로 개설공사…', url: 'https://b.kr/1' },
    { title: '온전한 제목', url: 'https://a.kr/2' },
  ];
  const read = async (url) => {
    if (url.includes('b.kr')) throw new Error('막힘');
    return { html };
  };
  assert.equal(await fillTitles(list, { read }), 1);
  assert.deepEqual(list.map((n) => isCut(n.title)), [false, true, false]);
});

test('채워 둔 제목은 목록에서 다시 잘려 와도 남는다', () => {
  const map = new Map([['a', { id: 'a', title: '사업A 도로 개설공사 열람 공고', date: '2026-12-24' }]]);
  addNotice(map, { id: 'a', title: '사업A 도로 개설...', date: '2026-12-24' });
  assert.equal(map.get('a').title, '사업A 도로 개설공사 열람 공고');
});

test('첨부파일 주소를 공고 주소로 쓰지 않는다', () => {
  const read = (link) => parseNoticeTableHtml(
    `<table><tr><th>번호</th><th>제목</th><th>부서</th><th>등록일</th><th>파일</th></tr><tr><td>1</td><td>${link}</td><td>건설과</td><td>2026-12-24</td>
     <td><a href="/component/file/zipdownload.do?q_fileSn=1">첨부파일</a></td></tr></table>`,
    { baseUrl: 'https://www.nowon.kr/www/user/bbs/BD_selectBbsList.do?q_bbsCode=1003' })[0].url;
  assert.match(read(`<a href="javascript:opView('20261224182951155');">도로 개설공사 공고</a>`), /BD_selectBbs\.do\?q_bbsCode=1003.*q_bbscttSn=20261224182951155$/);
  assert.match(read('<a href="#">도로 개설공사 공고</a>'), /BD_selectBbsList/);
});

test('공고를 한 줄씩 늘어놓은 목록을 모두 읽는다', () => {
  const item = (i) => `<li><a href="?amode=view&mgtNo=${100 + i}&cd=01"><strong>도로 개설공사 ${i}구간 열람 공고</strong>
    <span>고시번호 : BB시 공고 제2026-${20 + i}호</span><span>등록일 : 2026-12-24</span><span>공고기간 : 2026-12-24~2026-12-31</span><span>담당부서 : 건설과</span></a></li>`;
  const menu = '<ul><li>홈</li><li>알림</li><li>기준일 2026-12-24</li></ul>';
  for (const n of [10, 3, 1]) {
    const list = parseNoticeTableHtml(`${menu}<ul>${Array.from({ length: n }, (_, i) => item(i + 1)).join('')}</ul>`, { baseUrl: 'https://a.kr/b.web' });
    assert.equal(list.length, n);
    assert.equal(list[0].title, '도로 개설공사 1구간 열람 공고');
    assert.match(list[0].noticeNo, /공고 제2026-21호$/);
    assert.match(list[0].url, /mgtNo=101/);
  }
});
