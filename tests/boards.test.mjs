import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGyeonggiJson, parseYeonggwangJson } from '../scripts/crawl.mjs';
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
