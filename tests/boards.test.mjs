import test from 'node:test';
import assert from 'node:assert/strict';
import { findBoardLinks, isBusyBoard, looksLikeNotices, parseGyeonggiJson, parseYeonggwangJson } from '../scripts/crawl.mjs';
import { parseNoticeTableHtml } from '../scripts/parsers.mjs';

test('영광군·경기도 목록과 시·도 누리집의 원문 주소를 읽는다', () => {
  const yg = parseYeonggwangJson({
    data: {
      paginationInfo: {
        content: [
          { postSeq: 7, bbsSeq: 11, title: '가 &lt;2차&gt;', ancmtNo: 'AA군 공고 제2026-1호', ntceBeginDt: '2026-01-02 00:00:00' },
          { postSeq: 8, bbsSeq: 11, title: '묵은 공고' },
        ],
      },
    },
  });
  assert.deepEqual([yg.length, yg[0].title, yg[0].date], [1, '가 <2차>', '2026-01-02']);
  assert.match(yg[0].url, /\/www\/bbs\/11\/7$/);
  const gg = parseGyeonggiJson({ items: [{ B_IDX: '9', SUBJECT: '나', WRITER: '과', WRITE_DATE2: '2026-01-02' }] });
  assert.match(gg[0].url, /bIdx=9&/);
});

test('단추로만 여는 시·도 게시판도 원문 주소를 만든다', () => {
  const read = (baseUrl, click) =>
    parseNoticeTableHtml(
      `<table><tr><th>번호</th><th>제목</th><th>등록일</th></tr>
       <tr><td>1</td><td><a href="javascript:${click}">AA지구 도로 개설 공고</a></td><td>2026-01-02</td></tr></table>`,
      { mode: 'generic', baseUrl }
    )[0].url;
  assert.equal(
    read('https://www.seoul.go.kr/news/news_notice.do?srchText=a', "fnTbbsView('12');"),
    'https://www.seoul.go.kr/news/news_notice.do?nttNo=12'
  );
  assert.equal(
    read('https://www.gwd.go.kr/portal/bulletin/notification?searchKeyword=a', 'goPage(34);'),
    'https://www.gwd.go.kr/portal/bulletin/notification?articleSeq=34'
  );
  assert.match(
    read('https://www.daegu.go.kr/index.do?menu_id=1&menu_link=/front/daeguSidoGosi/daeguSidoGosiList.do', "fn_goLinkView('56', 'A')"),
    /daeguSidoGosiView\.do&sno=56&gosi_gbn=A$/
  );
});

test('공고번호와 제목이 한 칸에 있어도 부서 이름을 제목으로 읽지 않는다', () => {
  const row = (n) =>
    `<tr><td>${n}</td><td>가나시 공고 제2026-${n}호 <br><a href="./view.do?no=${n}">도로 개설 보상계획 열람 공고</a></td><td>도로과</td><td>2026-12-24</td></tr>`;
  const html = `<table><thead><tr><th>번호</th><th>고시공고번호 / 제목</th><th>담당부서</th><th>등록일</th></tr></thead><tbody>${row(12)}${row(13)}</tbody></table>`;
  const [first] = parseNoticeTableHtml(html, { baseUrl: 'https://www.example.go.kr/www/list.do' });
  assert.equal(first.title, '도로 개설 보상계획 열람 공고');
  assert.equal(first.noticeNo, '가나시 공고 제2026-12호');
  assert.equal(first.department, '도로과');
});

test('메뉴 경로나 되풀이되는 부서 이름은 공고 목록으로 보지 않는다', () => {
  const rows = (...titles) => titles.map((title) => ({ title, noticeNo: '', date: '2026-12-24' }));
  assert.equal(looksLikeNotices(rows('소식 > 시정소식 > 공고/고시', '복지 > 분묘개장 공고')), false);
  assert.equal(looksLikeNotices(rows('도로과', '도로과', '공원과')), false);
  assert.equal(looksLikeNotices(rows('실시계획 인가 고시', '보상계획 열람 공고')), true);
});

test('통합검색 화면과 다른 기관 누리집은 게시판 후보에 넣지 않는다', () => {
  const html = `<a href="/search.web?sstring=x">공고</a><a href="https://council.example.go.kr/list.do">공고</a><a href="https://www.other.go.kr/gosi/list.do">고시공고</a><a href="/gosi/list.do">고시/공고</a>`;
  assert.deepEqual(findBoardLinks(html, 'https://www.example.go.kr/'), ['https://www.example.go.kr/gosi/list.do']);
});

test('드문드문 올라오는 게시판은 고시공고 게시판으로 보지 않는다', () => {
  const on = (...dates) => dates.map((date) => ({ title: '위원 모집 공고', noticeNo: '', date }));
  assert.equal(isBusyBoard(on('2026-12-03', '2026-10-14', '2025-11-29', '2025-10-21', '2025-10-13'), '2026-12-24'), false);
  assert.equal(isBusyBoard(on('2026-12-24', '2026-12-23', '2026-12-22', '2026-12-10', '2026-12-01'), '2026-12-24'), true);
});

test('부서 칸의 전화번호·날짜, 제목 끝 새글 표시를 떼고 스크립트 링크를 상세 주소로 읽음', async () => {
  const { parseNoticeTableHtml } = await import('../scripts/parsers.mjs');
  const gwanak = parseNoticeTableHtml(
    `<table><tr><th>번호</th><th>공고번호</th><th>제목</th><th>공고일자</th><th>마감일자</th><th>담당부서</th><th>등록일</th><th>조회수</th></tr>
     <tr><td>1</td><td>사업A 공고 제2026-1호</td><td><a href="#view" onclick="doBbsFView('42665');return false;">도로점용허가기간 만료 안내</a>
     <td>2026-12-24</td><td>2027-01-07</td><td>도시관리과</td><td>20261224</td><td>2</td></tr></table>`,
    { baseUrl: 'https://www.gwanak.go.kr/site/gwanak/ex/bbsNew/List.do?typeCode=1' }
  )[0];
  assert.doesNotMatch(gwanak.department, /\d/);
  assert.equal(gwanak.url, 'https://www.gwanak.go.kr/site/gwanak/ex/bbsNew/View.do?not_ancmt_mgt_no=42665&typeCode=1');
  const phone = parseNoticeTableHtml(
    `<table><tr><th>번호</th><th>제목</th><th>담당부서</th><th>등록일</th></tr>
     <tr><td>1</td><td><a href="/v?n=1">면접시험 합격자 공고 새로운글</a></td><td>건축과 ( 055-000-0000 )</td><td>2026-12-24</td></tr></table>`,
    { baseUrl: 'https://example.go.kr/list' }
  )[0];
  assert.equal(phone.department, '건축과');
  assert.equal(phone.title, '면접시험 합격자 공고');
});

test('상세 화면에서 등록일을 읽음', async () => {
  const { detailDate } = await import('../scripts/crawl.mjs');
  assert.equal(detailDate('<li>담당부서 : 건축과</li><li>등록일 : 2026-05-21</li>'), '2026-05-21');
  assert.equal(detailDate('<p>내용</p>'), '');
});

test('구청 누리집의 새올 목록에서 상세 주소를 읽음', async () => {
  const { parseNoticeTableHtml } = await import('../scripts/parsers.mjs');
  const [n] = parseNoticeTableHtml(
    `<table><tr><th>순번</th><th>공고번호</th><th>제목</th><th>담당부서</th><th>게재일자</th></tr>
     <tr><td>1</td><td>BB구 고시 제2026-1호</td><td><a href="#" onclick="fn_search_view('55667'); return false;">실시계획인가 고시</a></td><td>건축과</td><td>2026-12-24</td></tr></table>`,
    { baseUrl: 'https://example.go.kr/prog/saeolGosi/GOSI/kor/sub04_02_01/list.do' }
  );
  assert.equal(n.url, 'https://example.go.kr/prog/saeolGosi/GOSI/kor/sub04_02_01/view.do?notAncmtMgtNo=55667');
});

test('대전시 모음 게시판만 읽힌 구는 재수집 때 다시 읽음', async () => {
  const { isSubstitute } = await import('../scripts/crawl.mjs');
  assert.equal(isSubstitute({ type: 'daejeon-hub' }), true);
  assert.equal(isSubstitute({ type: 'homepage-discover' }), true);
  assert.equal(isSubstitute({ type: 'saeol' }), false);
  assert.equal(isSubstitute({ type: 'generic-table' }), false);
});
