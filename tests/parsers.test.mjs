import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseNoticeTableHtml,
  parseDaejeonHubHtml,
  extractDaejeonHubOrgParam,
  matchKeywords,
  normalizeDate,
} from '../scripts/parsers.mjs';
import { decodeKoreanHtml, encodeEucKrPercent } from '../scripts/http.mjs';

test('encodeEucKrPercent encodes Korean strings in EUC-KR percent format', () => {
  assert.equal(encodeEucKrPercent('고시'), '%B0%ED%BD%C3');
  assert.equal(encodeEucKrPercent('2026'), '2026');
  assert.equal(encodeEucKrPercent('공고'), '%B0%F8%B0%ED');
});

test('extractDaejeonHubOrgParam reads organ select option values', () => {
  const html = `
    <select name="orgCode">
      <option value="">전체</option>
      <option value="3640000">동구청</option>
      <option value="3650000">중구청</option>
      <option value="3670000">유성구청</option>
    </select>
  `;
  assert.deepEqual(extractDaejeonHubOrgParam(html, '중구'), {
    fieldName: 'orgCode',
    value: '3650000',
  });
  assert.deepEqual(extractDaejeonHubOrgParam(html, '유성구'), {
    fieldName: 'orgCode',
    value: '3670000',
  });
});

test('normalizeDate handles Korean date formats', () => {
  assert.equal(normalizeDate('2026-12-24'), '2026-12-24');
  assert.equal(normalizeDate('2026.12.4'), '2026-12-04');
  assert.equal(normalizeDate('2026/1/9'), '2026-01-09');
  assert.equal(normalizeDate('20261225'), '2026-12-25');
  assert.equal(normalizeDate('26.12.24'), '2026-12-24');
});

test('matchKeywords matches case-insensitively and ignores whitespace', () => {
  const kws = ['도시계획', '실시계획', '공원', '도로'];
  assert.deepEqual(
    matchKeywords('도시 계획 시설 도로 개설 실시계획 인가 고시', kws),
    ['도시계획', '실시계획', '도로']
  );
  assert.deepEqual(matchKeywords('2026년 기간제 근로자 채용 공고', kws), []);
});

test('parseNoticeTableHtml parses Saeol table and builds detail URL', () => {
  const html = `
    <table class="table">
      <thead>
        <tr>
          <th>번호</th><th>고시공고번호</th><th>제목</th><th>담당부서</th><th>등록일</th><th>조회수</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>2762</td>
          <td>천안시 고시 제2026-499호</td>
          <td><a href="#none" onclick="searchDetail('98765')">도시계획시설 도로 개설 실시계획 인가 고시</a></td>
          <td>건설도로과</td>
          <td>2026-12-24</td>
          <td>12</td>
        </tr>
        <tr>
          <td>2761</td>
          <td>천안시 공고 제2026-3510호</td>
          <td><a href="#none" onclick="searchDetail('98764')">일반 기간제 채용 공고</a></td>
          <td>행정지원과</td>
          <td>2026-12-23</td>
          <td>5</td>
        </tr>
      </tbody>
    </table>
  `;

  const items = parseNoticeTableHtml(html, {
    mode: 'saeol',
    host: 'eminwon.cheonan.go.kr',
    protocol: 'https',
    seCode: '01,02,03,04,05',
    baseUrl: 'https://eminwon.cheonan.go.kr/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do',
  });

  assert.equal(items.length, 2);
  assert.equal(items[0].noticeNo, '천안시 고시 제2026-499호');
  assert.equal(items[0].title, '도시계획시설 도로 개설 실시계획 인가 고시');
  assert.equal(items[0].department, '건설도로과');
  assert.equal(items[0].date, '2026-12-24');
  assert.ok(items[0].url.includes('not_ancmt_mgt_no=98765'));
  assert.ok(items[0].url.includes('subCheck=N'));
  assert.ok(items[0].url.startsWith('https://eminwon.cheonan.go.kr/'));
});

test('parseDaejeonHubHtml filters by district', () => {
  const html = `
    <table>
      <tr><th>번호</th><th>기관</th><th>분류</th><th>제목</th><th>등록일</th></tr>
      <tr>
        <td>18479</td><td>[유성구]</td><td>고시</td>
        <td><a href="/drh/view.do?id=1">유성 진입도로 개설 고시</a></td>
        <td>2026-12-24</td>
      </tr>
      <tr>
        <td>18478</td><td>[동구]</td><td>공고</td>
        <td><a href="/drh/view.do?id=2">동구 일반 공고</a></td>
        <td>2026-12-24</td>
      </tr>
    </table>
  `;

  const yuseong = parseDaejeonHubHtml(
    html,
    'https://www.daejeon.go.kr/drh/MediaList.do?notiType=NOTI_06',
    '유성구'
  );
  assert.equal(yuseong.length, 1);
  assert.equal(yuseong[0].title, '유성 진입도로 개설 고시');
  assert.equal(yuseong[0].url, 'https://www.daejeon.go.kr/drh/view.do?id=1');
});

test('decodeKoreanHtml decodes EUC-KR buffers cleanly', () => {
  const eucBytes = Buffer.from([0xb0, 0xed, 0xbd, 0xc3, 0xb0, 0xf8, 0xb0, 0xed]);
  const decoded = decodeKoreanHtml(eucBytes, 'text/html; charset=EUC-KR');
  assert.equal(decoded, '고시공고');
});

test('decodeKoreanHtml overrides false EUC-KR header when bytes are valid UTF-8 Korean', () => {
  const utf8Html = Buffer.from(
    '<meta charset="euc-kr"><td>광주광역시 광산구 공고 제2026-1호 열람공고</td>',
    'utf-8'
  );
  const decoded = decodeKoreanHtml(utf8Html, 'text/html; charset=EUC-KR');
  assert.ok(decoded.includes('광주광역시 광산구 공고 제2026-1호 열람공고'));
  assert.ok(!decoded.includes('\uFFFD'));
});

test('parseNoticeTableHtml extracts Saeol detail URL in generic mode for /emwp/ pages', () => {
  const html = `
    <table>
      <tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr>
        <td onclick="javaScript:searchDetail('39808')">18384</td>
        <td>화순군 공고 제2026-1호</td>
        <td onclick="javaScript:searchDetail('39808')">군계획시설 도로사업 열람공고</td>
        <td>건설과</td>
        <td>2026-12-24</td>
      </tr>
    </table>
  `;
  const items = parseNoticeTableHtml(html, {
    mode: 'generic',
    baseUrl: 'https://eminwon.hwasun.go.kr/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do',
  });
  assert.equal(items.length, 1);
  assert.ok(items[0].url.includes('not_ancmt_mgt_no=39808'));
  assert.ok(items[0].url.includes('subCheck=N'));
});

test('parseNoticeTableHtml keeps subCheck=Y for Gangseo and dynamic host for Incheon SAPGosi', () => {
  const saeolHtml = `
    <table>
      <tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr><td>1</td><td>강서구 공고 제2026-1호</td><td><a href="#none" onclick="searchDetail('12345')">강서 공원조성계획 공고</a></td><td>도시과</td><td>2026-12-24</td></tr>
    </table>
  `;
  const gangseo = parseNoticeTableHtml(saeolHtml, {
    mode: 'saeol',
    host: 'eminwon.gangseo.seoul.kr',
    protocol: 'https',
    baseUrl: 'https://eminwon.gangseo.seoul.kr/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do',
  });
  assert.ok(gangseo[0].url.includes('subCheck=Y'));

  const sapHtml = `
    <table>
      <tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr><td>1</td><td>인천광역시 고시 제2026-10호</td><td><a href="#none" onclick="goView('55512')">인천 도시계획시설 결정 고시</a></td><td>도시과</td><td>2026-12-24</td></tr>
    </table>
  `;
  const incheon = parseNoticeTableHtml(sapHtml, {
    mode: 'chungnam-sap',
    baseUrl: 'https://announce.incheon.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchList&flag=gosiGL&svp=Y&sido=ic',
  });
  assert.ok(incheon[0].url.startsWith('https://announce.incheon.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?'));
  assert.ok(incheon[0].url.includes('sido=ic'));
  assert.ok(incheon[0].url.includes('sno=55512'));
});

test('parseNoticeTableHtml strips stale jsessionid from CMS links', () => {
  const html = `
    <table>
      <tr><th>번호</th><th>제목</th><th>등록일</th></tr>
      <tr><td>1</td><td><a href="/www/selectBbsNttView.do;jsessionid=ABCDEF123?key=821&nttNo=99">횡성군 공원조성계획 공고</a></td><td>2026-12-24</td></tr>
    </table>
  `;
  const items = parseNoticeTableHtml(html, {
    mode: 'generic',
    baseUrl: 'https://www.hsg.go.kr/www/selectBbsNttList.do',
  });
  assert.equal(items[0].url, 'https://www.hsg.go.kr/www/selectBbsNttView.do?key=821&nttNo=99');
});

test('parseNoticeTableHtml recovers real title and filters header/HTML garbage rows', () => {
  const html = `
    <table>
      <tr><th>번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr>
        <td>10</td>
        <td>동구 고시 제2026-105호</td>
        <td onclick="searchDetail('77777')">동구 도로개설 실시계획 고시</td>
        <td>건설과</td>
        <td>2026-12-24</td>
      </tr>
      <tr>
        <td>9</td>
        <td>" class="general_dot"></td>
        <td>2026-12-24</td>
      </tr>
      <tr>
        <td>8</td>
        <td>담당부서</td>
        <td>2026-12-24</td>
      </tr>
      <tr>
        <td>7.5</td>
        <td>게재기간 조회수</td>
        <td>2026-12-24</td>
      </tr>
      <tr>
        <td>7</td>
        <td>화성시 공고 제2026-10호</td>
        <td onclick="searchDetail('77778')">"화성 도시계획도로 개설사업" 열람 공고</td>
        <td>도로과</td>
        <td>2026-12-24</td>
      </tr>
    </table>
  `;
  const items = parseNoticeTableHtml(html, {
    mode: 'saeol',
    host: 'eminwon.donggu.kr',
    protocol: 'https',
    baseUrl: 'https://eminwon.donggu.kr/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do',
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].noticeNo, '동구 고시 제2026-105호');
  assert.equal(items[0].title, '동구 도로개설 실시계획 고시');
  assert.equal(items[1].title, '"화성 도시계획도로 개설사업" 열람 공고');
});

test('parseNoticeTableHtml parses UL-row CSS table layout cleanly', () => {
  const html = `
    <div class="tstyle_list">
      <div class="dhead">
        <ul>
          <li class="col01">번호</li>
          <li class="col02 blind">고시공고번호</li>
          <li class="title">제목</li>
          <li class="col03">담당부서</li>
          <li class="col04">등록일</li>
          <li class="col05">조회수</li>
        </ul>
      </div>
      <div class="dbody">
        <ul>
          <li class="col01"><a href="#" onclick="javaScript:searchDetail('44318')">32483</a></li>
          <li class="col02 blind"><a href="#" onclick="javaScript:searchDetail('44318')">동구 산수1동 공고 제2026-32호</a></li>
          <li class="title"><a href="#" onclick="javaScript:searchDetail('44318')">산수1동 주민자치회 위원 모집 공고</a></li>
          <li class="col03"><a href="#" onclick="javaScript:searchDetail('44318')">산수1동</a></li>
          <li class="col04"><a href="#" onclick="javaScript:searchDetail('44318')">2026-12-25</a></li>
          <li class="col05"><a href="#" onclick="javaScript:searchDetail('44318')">79</a></li>
        </ul>
      </div>
    </div>
  `;
  const items = parseNoticeTableHtml(html, {
    mode: 'saeol',
    host: 'eminwon.donggu.kr',
    protocol: 'https',
    baseUrl: 'https://eminwon.donggu.kr/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do',
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].noticeNo, '동구 산수1동 공고 제2026-32호');
  assert.equal(items[0].title, '산수1동 주민자치회 위원 모집 공고');
  assert.equal(items[0].department, '산수1동');
  assert.equal(items[0].date, '2026-12-25');
  assert.ok(items[0].url.includes('not_ancmt_mgt_no=44318'));
});

test('parseNoticeTableHtml blocks tel: links, extracts data-action/saeolGosi/opDetail URLs, and keeps title with embedded noticeNo', () => {
  const changwonHtml = `
    <table>
      <tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr>
        <td>1</td>
        <td>창원시 공고 제2026-1호</td>
        <td><a href="#">도로개설 열람공고</a></td>
        <td>도로과 (<a href="tel:055-212-4644">055-212-4644</a>)</td>
        <td>2026-12-24</td>
      </tr>
    </table>
  `;
  const cw = parseNoticeTableHtml(changwonHtml, {
    mode: 'generic',
    baseUrl: 'https://www.changwon.go.kr/cwportal/10310/10438/10439.web',
  });
  assert.equal(cw.length, 1);
  assert.ok(!cw[0].url.startsWith('tel:'));
  assert.equal(cw[0].url, 'https://www.changwon.go.kr/cwportal/10310/10438/10439.web');

  const siheungHtml = `
    <table>
      <tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr>
        <td>1</td>
        <td>시흥시 공고 제2026-1호</td>
        <td><a href="#" data-action="/main/saeol/gosi/view.do?notAncmtMgtNo=87877&mId=0401040100" onclick="req.post(this)">시흥 공원조성계획 공고</a></td>
        <td>도시과</td>
        <td>2026-12-24</td>
      </tr>
    </table>
  `;
  const sh = parseNoticeTableHtml(siheungHtml, {
    mode: 'generic',
    baseUrl: 'https://www.siheung.go.kr/main/saeol/gosi/list.do?mId=0401040100',
  });
  assert.equal(sh[0].url, 'https://www.siheung.go.kr/main/saeol/gosi/view.do?notAncmtMgtNo=87877&mId=0401040100');

  const gongjuHtml = `
    <table>
      <tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr>
        <td>1</td>
        <td>공주시 공고 제2026-1호</td>
        <td><a href="#" onclick="fn_search_detail('61425'); return false;">공주시 설계공모 결과 공고</a></td>
        <td>건설과</td>
        <td>2026-12-24</td>
      </tr>
    </table>
  `;
  const gj = parseNoticeTableHtml(gongjuHtml, {
    mode: 'generic',
    baseUrl: 'https://www.gongju.go.kr/prog/saeolGosi/GOSI_03/sub04_03_03/list.do',
  });
  assert.equal(gj[0].url, 'https://www.gongju.go.kr/prog/saeolGosi/GOSI_03/sub04_03_03/view.do?notAncmtMgtNo=61425');

  const embeddedNoHtml = `
    <table>
      <tr><th>번호</th><th>제목</th><th>부서</th><th>등록일</th></tr>
      <tr>
        <td>1</td>
        <td>압류자동차 공매 공고(울산 동구 제2026-1274호)</td>
        <td>세무2과</td>
        <td>2026-12-21</td>
      </tr>
    </table>
  `;
  const emb = parseNoticeTableHtml(embeddedNoHtml, {
    mode: 'generic',
    baseUrl: 'https://eminwon.donggu.ulsan.kr/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do',
  });
  assert.equal(emb[0].title, '압류자동차 공매 공고(울산 동구 제2026-1274호)');
  assert.equal(emb[0].department, '세무2과');
});

test('parseNoticeTableHtml handles HTML5 rows with omitted </tr> tags', () => {
  const html = `
    <table>
      <thead><tr><th>번호</th><th>고시공고번호</th><th>제목</th><th>담당부서</th><th>등록일</th></tr></thead>
      <tbody>
        <tr><td>18188</td><td>완도군 고시 제2026-316호</td><td><a href="/wando/sub.cs?m=1031&nttId=32026">완도 관광안내소 채용 공고</a></td><td>관광과</td><td>2026-12-24</td>
        <tr><td>18187</td><td>완도군 공고 제2026-1251호</td><td><a href="/wando/sub.cs?m=1031&nttId=32032">보건의료원 채용 공고</a></td><td>보건행정과</td><td>2026-12-23</td>
      </tbody>
    </table>
  `;
  const items = parseNoticeTableHtml(html, {
    mode: 'generic',
    baseUrl: 'https://www.wando.go.kr/wando/sub.cs?m=318',
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].noticeNo, '완도군 고시 제2026-316호');
  assert.equal(items[0].title, '완도 관광안내소 채용 공고');
  assert.equal(items[0].url, 'https://www.wando.go.kr/wando/sub.cs?m=1031&nttId=32026');
  assert.equal(items[1].title, '보건의료원 채용 공고');
});


