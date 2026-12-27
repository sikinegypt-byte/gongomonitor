const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '·',
  bull: '•',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  ndash: '–',
  mdash: '—',
};

export function decodeHtmlEntities(str = '') {
  return str
    .replace(/&amp;(?=#x?[0-9a-f]+;)/gi, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (m, name) => HTML_ENTITIES[name.toLowerCase()] ?? m);
}

export function stripTags(html = '') {
  return decodeHtmlEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const dateText = (y, m, d) =>
  Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31
    ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
    : '';

export function normalizeDate(raw = '') {
  const text = String(raw).trim();
  const m = text.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (m) {
    return dateText(m[1], m[2], m[3]);
  }
  const compact = text.match(/\b(20\d{2})(\d{2})(\d{2})\b/);
  if (compact) {
    return dateText(compact[1], compact[2], compact[3]);
  }
  const shortY = text.match(/\b(2\d)\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\b/);
  if (shortY) {
    return dateText(`20${shortY[1]}`, shortY[2], shortY[3]);
  }
  return '';
}

export function foldText(text) {
  return String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

export function matchKeywords(text, keywords) {
  const haystack = foldText(text);
  const matched = [];
  for (const kw of keywords) {
    const needle = foldText(kw);
    if (!needle) continue;
    if (haystack.includes(needle)) {
      matched.push(kw);
    }
  }
  return matched;
}

function extractAttr(tag, attrName) {
  const re = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

export function extractTables(html) {
  const tables = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tm;
  while ((tm = tableRe.exec(html)) !== null) {
    const tableBody = tm[1];
    const rows = [];
    const trRe = /<tr\b([^>]*)>([\s\S]*?)(?=<\/tr>|<tr\b|<\/tbody>|<\/thead>|<\/tfoot>|$)/gi;
    let rm;
    while ((rm = trRe.exec(tableBody)) !== null) {
      const trAttrs = rm[1] || '';
      const trContent = rm[2] || '';
      const cells = [];
      const cellRe = /<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let cm;
      while ((cm = cellRe.exec(trContent)) !== null) {
        const tag = cm[1].toLowerCase();
        const raw = cm[3];
        const aMatch = raw.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
        const rawHref = aMatch ? extractAttr(aMatch[1], 'href') : '';
        const dataHref = aMatch
          ? extractAttr(aMatch[1], 'data-action') ||
            extractAttr(aMatch[1], 'data-href') ||
            extractAttr(aMatch[1], 'data-url')
          : '';
        const effectiveHref =
          rawHref && !rawHref.trim().startsWith('#') && !/^javascript:/i.test(rawHref.trim())
            ? rawHref
            : dataHref || rawHref;
        cells.push({
          tag,
          text: stripTags(raw),
          raw,
          attrs: cm[2] || '',
          href: effectiveHref,
          onclick:
            (aMatch ? extractAttr(aMatch[1], 'onclick') : '') ||
            extractAttr(cm[2] || '', 'onclick'),
          linkText: aMatch ? stripTags(aMatch[2]) : '',
        });
      }
      if (cells.length > 0) {
        rows.push({
          cells,
          onclick: extractAttr(trAttrs, 'onclick'),
          isHeader: cells.every((c) => c.tag === 'th'),
        });
      }
    }
    if (rows.length > 0) {
      tables.push(rows);
    }
  }
  return tables;
}

const SAEOL_SUBCHECK_Y_HOSTS = /(?:^|\.)(?:gangseo\.seoul\.kr|gangseo\.eminwon\.seoul\.kr|mokpo\.go\.kr)$/i;

function buildSaeolDetailUrl(mgtNo, { host, protocol = 'https', seCode = '01,02,03,04,05,06' }) {
  const subCheck = SAEOL_SUBCHECK_Y_HOSTS.test(host || '') ? 'Y' : 'N';
  const params = new URLSearchParams({
    jndinm: 'OfrNotAncmtEJB',
    context: 'NTIS',
    method: 'selectOfrNotAncmt',
    methodnm: 'selectOfrNotAncmtRegst',
    homepage_pbs_yn: 'Y',
    subCheck,
    not_ancmt_se_code: seCode,
    not_ancmt_mgt_no: String(mgtNo),
  });
  return `${protocol}://${host}/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do?${params.toString()}`;
}

const DAEJEON_GU_HOSTS = {
  seogu: 'eminwon.seogu.go.kr',
  yuseonggu: 'eminwon.yuseong.go.kr',
  djjunggu: 'eminwon.djjunggu.go.kr',
  donggu: 'eminwon.donggu.go.kr',
  daedeokgu: 'eminwon.daedeok.go.kr',
};

function extractSaeolMgtNo(str = '') {
  if (!str) return '';
  const paramMatch = str.match(/not_ancmt_mgt_no=(\d+)/i);
  if (paramMatch) return paramMatch[1];
  const fnMatch = str.match(
    /(?:searchDetail|fnDetail|goDetail|selectDetail|viewDetail|fn_view|fnView|detailView)\s*\(\s*['"]?(\d{3,})['"]?/i
  );
  if (fnMatch) return fnMatch[1];
  const anyNum = str.match(/['"](\d{4,})['"]/);
  return anyNum ? anyNum[1] : '';
}

function resolveLink(href, baseUrl) {
  if (!href) return '';
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|tel|mailto|data):/i.test(trimmed)) return '';
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
    return resolved.toString().replace(/;jsessionid=[^?&#]+/i, '');
  } catch {
    return '';
  }
}

/** 누르면 스크립트로 넘어가는 게시판의 상세 화면 주소. [게시판 주소, 누를 때의 글귀, 상세 주소 만들기] */
const SCRIPT_VIEWS = [
  [/^https?:\/\/www\.gwanak\.go\.kr\/site\/gwanak\/ex\/bbsNew\/List\.do/, /doBbsFView\(\s*'(\d+)'/, (no, u) =>
    `/site/gwanak/ex/bbsNew/View.do?not_ancmt_mgt_no=${no}&typeCode=${u.searchParams.get('typeCode') || '1'}`],
  [/^https?:\/\/www\.ansan\.go\.kr\/www\/common\/bbs\/selectPageListBbs\.do/, /fnGoDetail\(\s*'?(\d+)/, (no, u) =>
    `/www/common/bbs/selectBbsDetail.do?bbs_code=${u.searchParams.get('bbs_code') || ''}&bbs_seq=${no}`],
  [/^https?:\/\/www\.gb\.go\.kr\/page\/(?:10109\/67\.do|link\.do\?mn=10109)/, /boardList\.view\(\s*'(\d+)'/, (no) =>
    `/board/view.do?mn=10109&pageNo=67&pageDtlOrdrNo=1&boardMngNo=71&boardNo=${no}`],
  [/^https?:\/\/www\.daejeon\.go\.kr\/drh\/MediaList\.do/, /popupCenterNew\(\s*'(\w+)'\s*,\s*'(\d+)'/, (org, u, no) =>
    DAEJEON_GU_HOSTS[org] && buildSaeolDetailUrl(no, { host: DAEJEON_GU_HOSTS[org] })],
  [/\/prog\/saeolGosi\/.+\/list\.do/, /data-(?:list-no|not-ancmt-mgt-no)="(\d+)"/, (no, u) =>
    `${u.pathname.replace(/list\.do$/, 'view.do')}?notAncmtMgtNo=${no}`],
  [/\/portal\/saeol\/gosi\/list\.do/, /gosiView\(\s*'\w+'\s*,\s*'\w+'\s*,\s*'(\d+)'/, (no, u) =>
    `/portal/saeol/gosi/view.do?mId=${u.searchParams.get('mId') || ''}&notAncmtMgtNo=${no}`],
  [/\/portal\/saeol\/gosiList\.do/, /boardView\(\s*'\d+'\s*,\s*'(\d+)'/, (no, u) =>
    `/portal/saeol/gosiView.do?notAncmtMgtNo=${no}&mId=${u.searchParams.get('mId') || ''}`],
  [/^https?:\/\/www\.gokseong\.go\.kr\/board\/GosiList\.do/, /searchDetail\(\s*'(\d+)'/, (no, u) =>
    `/board/GosiView.do?menuNo=${u.searchParams.get('menuNo') || ''}&not_ancmt_mgt_no=${no}`],
  [/^https?:\/\/www\.paju\.go\.kr\/user\/board\/BD_board\.list\.do/, /jsView\(\s*'(\d+)'\s*,\s*'(\d+)'/, (code, u, no) =>
    `/user/board/BD_board.view.do?bbsCd=${code}&q_ctgCd=${u.searchParams.get('q_ctgCd') || ''}&seq=${no}`],
  [/^https?:\/\/www\.donggu\.go\.kr\/dg\/kor\/article\/\w+/, /article\.view\(\s*'(\d+)'/, (no, u) =>
    `${u.pathname.match(/^\/dg\/kor\/article\/\w+/)[0]}/${no}`],
  [/^https?:\/\/www\.sokcho\.go\.kr\/sc\/portal\/sokchonews\/notification/, /notification-view-btn"\s+data-key="(\d+)"/, (no, u) =>
    `${u.pathname}?notAncmtMgtNo=${no}`],
  [/^https?:\/\/www\.nowon\.kr\/www\/user\/bbs\/BD_selectBbsList\.do/, /opView\(\s*'(\d+)'/, (no, u) =>
    `/www/user/bbs/BD_selectBbs.do?q_bbsCode=${u.searchParams.get('q_bbsCode') || ''}&q_clCode=${u.searchParams.get('q_clCode') || ''}&q_estnColumn1=${u.searchParams.get('q_estnColumn1') || ''}&q_ntceSiteCode=${u.searchParams.get('q_ntceSiteCode') || ''}&q_bbscttSn=${no}`],
  [/^https?:\/\/www\.seongnam\.go\.kr\/pm010301/, /f_view\(\s*'(\d+)'/, (no) => `/pm010301/${no}`],
];

/** 스크립트로 넘어가는 게시판이면 상세 화면 주소, 아니면 빈칸. */
function scriptViewUrl(source, baseUrl = '') {
  for (const [page, call, view] of SCRIPT_VIEWS) {
    const m = page.test(baseUrl) && source.match(call);
    const link = m && view(m[1], new URL(baseUrl), m[2]);
    if (link) return new URL(link, baseUrl).toString();
  }
  return '';
}

const TITLE_LABEL = /\s*(?:고시번호|공고번호|고시공고번호|등록일|공고기간|게재기간|담당자 연락처|담당부서)\s*[:：].*$/s;
const TITLE_TAIL = /\s+(?:새로운\s?글|새\s?글|new|N|첨부파일(?:\s?있음)?)$/;

/** 제목 칸에 함께 적힌 번호·등록일·담당부서와 새 글 표시를 뗀다. */
export function cleanTitle(title = '') {
  let t = String(title).replace(TITLE_LABEL, '').trim();
  // 휴대폰용 한 줄(날짜 | 담당자 | 제목)과 제목이 함께 적힌 칸.
  const mobile = t.match(/^20\d{2}-\d{2}-\d{2}\s*\|[^|]{0,20}\|\s*(.+)$/s);
  if (mobile) {
    t = mobile[1].trim();
    const half = t.slice(0, Math.floor(t.length / 2)).trim();
    if (half && t.slice(half.length).trim() === half) t = half;
  }
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(TITLE_TAIL, '').replace(/\s+NEW$/i, '').trim();
  }
  const dated = t.match(/^(?:[가-힣]{1,9}(?:과|동|실)\s+)?(.{6,}?(?:고시|공고|안내))\s+20\d{2}-\d{2}-\d{2}$/);
  return dated ? dated[1] : t || String(title).trim();
}

function isNoticeNoLike(text = '') {
  return /^(?:[가-힣a-zA-Z0-9()·.\s]{0,24}(?:고시|공고)\s*)?제\s*20\d{2}\s*[-–]\s*\d+\s*호$/.test(text.trim());
}

const HEADER_WORDS = new Set([
  '제목', '건명', '공고명', '고시공고번호', '고시번호', '공고번호', '고시공고구분',
  '번호', '연번', 'NO', '담당부서', '부서', '부서명', '작성자', '작성부서',
  '등록일', '등록일자', '게재일', '게재일자', '게재기간', '공고기간', '작성일',
  '고시일', '공고일', '조회', '조회수', '첨부', '첨부파일', '파일', '구분', '분류',
  '기관', '기관명', '자치구', '상태',
]);

function isHeaderOnlyTitle(title = '') {
  const words = title.split(/[\s/|·,-]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => HEADER_WORDS.has(w));
}

/** '산림과'·'평내동'처럼 부서 이름만 있는 글자. '조례 공포'·'최고공고'는 제목이다. */
function isDepartmentOnly(t = '') {
  return (
    /^[가-힣0-9·]{1,14}(?:과|동|면|읍|팀|담당관|보건소|사업소)$/.test(t) &&
    !/고시|공고|공람|열람|안내|모집|결정|인가|처분|송달|통지|허가|신청|예고|결과|효과|(?<![조양육])성과|계획/.test(t)
  );
}

/** 제목 칸에 번호·날짜·표 머리글·깨진 글자가 들어온 것을 가린다. */
export function isRealTitle(title = '', noticeNo = '') {
  const t = String(title).trim();
  return !(
    !t ||
    t === String(noticeNo).trim() ||
    /^[\d,]+$/.test(t) ||
    isNoticeNoLike(t) ||
    (normalizeDate(t) && t.length <= 12) ||
    isHeaderOnlyTitle(t) ||
    /\S > \S/.test(t) ||
    /^[\d\s()-]+$/.test(t) ||
    isDepartmentOnly(t) ||
    /class\s*=\s*["']|"\s*>|<\s*[a-z/]/i.test(t) ||
    /\uFFFD|[\uF900-\uFAFF]/.test(t + noticeNo)
  );
}

/** 부서 칸에 함께 적힌 전화번호를 뗀다. */
const cleanDepartment = (text = '') =>
  text.replace(/\s*\(?\s*(?:☎\s*)?0\d{1,2}\s*[-)]\s*\d{3,4}\s*-\s*\d{4}\s*\)?\s*$/, '').trim();

function detectColumns(headerCells) {
  const map = { no: -1, noticeNo: -1, title: -1, dept: -1, date: -1, org: -1 };
  headerCells.forEach((cell, idx) => {
    const t = cell.text.replace(/\s+/g, '');
    if (t === '번호' || t === '연번' || t === 'NO') map.no = idx;
    else if (/번호.*제목/.test(t)) map.title = idx;
    else if (t.includes('고시공고번호') || t.includes('고시번호') || t.includes('공고번호')) {
      map.noticeNo = idx;
    } else if (t.includes('제목') || t.includes('건명') || t.includes('공고명')) {
      map.title = idx;
    } else if (t.includes('기관') || t.includes('자치구')) {
      map.org = idx;
    } else if (t.includes('부서') || t.includes('작성자') || t.includes('담당')) {
      map.dept = idx;
    } else if (t.includes('등록일') || t.includes('게재일') || t.includes('작성일') || t.includes('고시일') || t.includes('일자')) {
      map.date = idx;
    }
  });
  return map;
}

function isNoticeTable(rows) {
  if (rows.length < 2) return false;
  const headerText = rows[0].cells.map((c) => c.text).join(' ');
  if (
    headerText.includes('고시') ||
    headerText.includes('공고') ||
    headerText.includes('제목') ||
    headerText.includes('등록일') ||
    headerText.includes('게재일')
  ) {
    return true;
  }

  return rows.some(
    (r) =>
      r.cells.length >= 3 &&
      r.cells.some((c) => Boolean(normalizeDate(c.text))) &&
      r.cells.some((c) => c.text.length >= 10)
  );
}

function parseRowHeuristically(row, colMap, options) {
  const cells = row.cells;
  if (cells.length < 3) return null;

  const fullRowText = cells.map((c) => c.text).join(' ');
  if (
    fullRowText.includes('등록된 게시물이 없습니다') ||
    fullRowText.includes('조회된 데이터가 없습니다') ||
    fullRowText.includes('검색 결과가 없습니다') ||
    fullRowText.includes('게시글이 없습니다')
  ) {
    return null;
  }

  let date = colMap.date >= 0 && cells[colMap.date] ? normalizeDate(cells[colMap.date].text) : '';
  if (!date) {
    for (const c of cells) {
      const d = normalizeDate(c.text);
      if (d) {
        date = d;
        break;
      }
    }
  }

  let noticeNo = colMap.noticeNo >= 0 && cells[colMap.noticeNo] ? cells[colMap.noticeNo].text : '';
  if (!noticeNo) {
    const noCell = cells.find((c) => isNoticeNoLike(c.text));
    if (noCell) noticeNo = noCell.text;
  }

  let titleCell = colMap.title >= 0 && cells[colMap.title] ? cells[colMap.title] : null;
  // 한 칸에 공고번호와 제목이 함께 있고 제목에만 링크가 걸린 표.
  const both = titleCell?.linkText && titleCell.text.match(/^(.{0,40}?(?:고시|공고)\s*제?\s*\d{4}\s*-\s*\d+\s*호)\s*(.+)$/);
  const linkedTitle = both && titleCell.linkText.trim().startsWith(both[2].trim().slice(0, 10));
  if (linkedTitle) noticeNo = both[1].trim();
  if (
    !linkedTitle &&
    (!titleCell ||
    !titleCell.text ||
    titleCell.text === noticeNo ||
    isNoticeNoLike(titleCell.text) ||
    /^[\d,]+$/.test(titleCell.text) ||
    (normalizeDate(titleCell.text) && titleCell.text.length <= 12))
  ) {
    titleCell =
      cells.find(
        (c) =>
          (c.href || c.onclick) &&
          c.text.length >= 4 &&
          c.text !== noticeNo &&
          !isNoticeNoLike(c.text) &&
          !/^[\d,]+$/.test(c.text) &&
          !(normalizeDate(c.text) && c.text.length <= 12)
      ) ||
      [...cells]
        .filter(
          (c) =>
            c.text !== noticeNo &&
            !isNoticeNoLike(c.text) &&
            !normalizeDate(c.text) &&
            !/^[\d,]+$/.test(c.text)
        )
        .sort((a, b) => b.text.length - a.text.length)[0];
  }

  const title = cleanTitle(titleCell?.linkText || titleCell?.text || '');
  if (title.length < 2 || !isRealTitle(title, noticeNo)) {
    return null;
  }

  let department = colMap.dept >= 0 && cells[colMap.dept] ? cleanDepartment(cells[colMap.dept].text) : '';
  if (department === title || /^\d+$/.test(department) || department.length > 35 || isNoticeNoLike(department)) {
    const titleIdx = titleCell ? cells.indexOf(titleCell) : -1;
    const afterTitle = titleIdx >= 0 ? cells.slice(titleIdx + 1) : [];
    const altDept = afterTitle.find(
      (c) =>
        c.text.length >= 2 &&
        c.text.length <= 24 &&
        !normalizeDate(c.text) &&
        !/^[\d,]+$/.test(c.text) &&
        !isNoticeNoLike(c.text) &&
        c.text !== title
    );
    department = altDept ? cleanDepartment(altDept.text) : '';
  }
  const org = colMap.org >= 0 && cells[colMap.org] ? cells[colMap.org].text : '';

  let url = '';
  const onclickSource = [
    titleCell?.onclick,
    titleCell?.href,
    row.onclick,
    ...cells.map((c) => c.onclick),
    ...cells.map((c) => c.href),
  ]
    .filter(Boolean)
    .join(' ');

  const isSaeolPage =
    options.mode === 'saeol' ||
    /\/emwp\/.*(?:OfrAction\.do|OfrNotAncmt)/i.test(options.baseUrl || '');

  if (isSaeolPage) {
    const mgtNo = extractSaeolMgtNo(onclickSource);
    if (mgtNo) {
      let host = options.host;
      let protocol = options.protocol;
      if ((!host || !protocol) && options.baseUrl) {
        try {
          const parsedBase = new URL(options.baseUrl);
          host = host || parsedBase.host;
          protocol = protocol || parsedBase.protocol.replace(':', '');
        } catch {
        }
      }
      if (host) {
        url = buildSaeolDetailUrl(mgtNo, { ...options, host, protocol: protocol || 'https' });
      }
    }
  }

  if (!url) {
    url =
      resolveLink(titleCell?.href, options.baseUrl) ||
      cells.map((c) => resolveLink(c.href, options.baseUrl)).find((u) => u && !/download/i.test(u)) ||
      options.baseUrl;
  }

  if (url === options.baseUrl && options.baseUrl) {
    if (/\/saeolGosi\/.*\/list\.do/i.test(options.baseUrl)) {
      const m = onclickSource.match(/fn_search_(?:detail|view)\s*\(\s*['"]?(\d{3,})['"]?/i);
      if (m) {
        try {
          const u = new URL(options.baseUrl);
          u.pathname = u.pathname.replace(/\/list\.do$/i, '/view.do');
          u.search = `?notAncmtMgtNo=${m[1]}`;
          url = u.toString();
        } catch {}
      }
    } else if (/BD_selectNftcBbsList\.do/i.test(options.baseUrl)) {
      const m = onclickSource.match(/opDetail\s*\(\s*['"]?(\d{3,})['"]?/i);
      if (m) {
        try {
          const u = new URL(options.baseUrl);
          const code = u.searchParams.get('q_nftcBbsCode') || '1001';
          u.pathname = u.pathname.replace(/BD_selectNftcBbsList\.do$/i, 'BD_selectNftcBbsDetail.do');
          u.search = `?q_nftcBbsCode=${encodeURIComponent(code)}&q_nftcBbsMgtno=${m[1]}`;
          url = u.toString();
        } catch {}
      }
    }
  }

  const plainViews = [
    [/^https:\/\/www\.seoul\.go\.kr\/news\/news_notice\.do/, /fnTbbsView\(\s*'(\d+)'/, 'nttNo'],
    [/^https:\/\/www\.gwd\.go\.kr\/portal\/bulletin\/notification/, /goPage\(\s*(\d+)\s*\)/, 'articleSeq'],
  ];
  for (const [page, call, param] of plainViews) {
    const m = page.test(options.baseUrl || '') && onclickSource.match(call);
    if (m) url = `${options.baseUrl.split('?')[0]}?${param}=${m[1]}`;
  }

  url = scriptViewUrl([onclickSource, ...cells.map((c) => c.raw)].join(' '), options.baseUrl) || url;

  if (url === options.baseUrl && /daeguSidoGosiList\.do/.test(options.baseUrl || '')) {
    const m = onclickSource.match(/fn_goLinkView\s*\(\s*'(\d+)'\s*,\s*'(\w+)'/);
    if (m) {
      const list = new URL(options.baseUrl);
      url = `${list.origin}${list.pathname}?menu_id=${list.searchParams.get('menu_id')}&menu_link=/front/daeguSidoGosi/daeguSidoGosiView.do&sno=${m[1]}&gosi_gbn=${m[2]}`;
    }
  }

  if (
    (options.mode === 'chungnam-sap' || /SAPGosiBizProcess\.do/i.test(options.baseUrl || '')) &&
    url === options.baseUrl
  ) {
    const snoMatch = onclickSource.match(/['"](\d{4,})['"]/);
    if (snoMatch) {
      try {
        const base = new URL(options.baseUrl || 'https://minwon.chungnam.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do');
        const sido = base.searchParams.get('sido') ?? 'cn';
        url = `${base.origin}${base.pathname}?command=searchDetail&flag=gosiGL&svp=Y&sido=${encodeURIComponent(sido)}&sno=${snoMatch[1]}&gosiGbn=A`;
      } catch {
        url = `https://minwon.chungnam.go.kr/citynet/jsp/sap/SAPGosiBizProcess.do?command=searchDetail&flag=gosiGL&svp=Y&sido=cn&sno=${snoMatch[1]}&gosiGbn=A`;
      }
    }
  }

  return {
    noticeNo,
    title,
    department,
    org,
    date,
    url,
  };
}

function parseNoticeListFallback(html, options = {}) {
  const results = [];
  const seen = new Set();
  // 번호·등록일을 이름표와 함께 적은 목록이면 한 건뿐이어도 공고로 본다.
  let labeled = false;
  const isSaeolPage =
    options.mode === 'saeol' ||
    /\/emwp\/.*(?:OfrAction\.do|OfrNotAncmt)/i.test(options.baseUrl || '');
  const blockRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    const inner = m[1];
    const linkMatches = [...inner.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
    if (inner.length > 3500 || linkMatches.length === 0 || linkMatches.length > 4) continue;
    const text = stripTags(inner);
    if (text.length < 10) continue;

    const date = normalizeDate(text);
    const noMatch = text.match(/([가-힣0-9\s]{0,18}(?:고시|공고)\s*제\s*20\d{2}\s*[-–]\s*\d+\s*호)/);
    if (!date && !noMatch) continue;
    const noticeNo = noMatch ? noMatch[1].trim() : '';

    let pickedLink = null;
    let title = '';
    for (const lm of linkMatches) {
      const lt = stripTags(lm[2]).trim();
      if (
        lt.length >= 4 &&
        lt !== noticeNo &&
        !isNoticeNoLike(lt) &&
        !isHeaderOnlyTitle(lt) &&
        !/^(?:이전글|다음글|목록|바로가기|상세보기|자세히보기)$/.test(lt)
      ) {
        pickedLink = lm;
        title = lt;
        break;
      }
    }
    if (!pickedLink) pickedLink = linkMatches[0];

    if (!title || title.length < 4 || title === noticeNo || isNoticeNoLike(title)) {
      title = text
        .replace(noticeNo, '')
        .replace(/20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}/g, '')
        .replace(/담당부서\s*[:：]\s*[가-힣0-9()·\s]{2,20}/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    }
    if (
      title.length < 4 ||
      !isRealTitle(title, noticeNo) ||
      /이전글|다음글|목록|바로가기/.test(title)
    ) {
      continue;
    }

    let url = '';
    if (isSaeolPage) {
      const mgtNo = extractSaeolMgtNo(inner);
      if (mgtNo) {
        let host = options.host;
        let protocol = options.protocol;
        if ((!host || !protocol) && options.baseUrl) {
          try {
            const parsedBase = new URL(options.baseUrl);
            host = host || parsedBase.host;
            protocol = protocol || parsedBase.protocol.replace(':', '');
          } catch {
          }
        }
        if (host) {
          url = buildSaeolDetailUrl(mgtNo, { ...options, host, protocol: protocol || 'https' });
        }
      }
    }
    if (!url) {
      const href = extractAttr(pickedLink[1], 'href');
      url = scriptViewUrl(inner, options.baseUrl) || resolveLink(href, options.baseUrl) || options.baseUrl;
    }

    title = cleanTitle(title);
    const dedupeKey = `${noticeNo}|${title}|${date}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    labeled ||= /고시번호\s*[:：]/.test(text) && /등록일\s*[:：]/.test(text);
    const deptMatch = text.match(/담당부서\s*[:：]\s*([가-힣0-9()·\s]{2,20})/);
    results.push({
      noticeNo,
      title,
      department: deptMatch ? deptMatch[1].trim() : '',
      org: '',
      date,
      url,
    });
  }
  return results.length >= 2 || labeled ? results : [];
}

function extractUlTables(html) {
  const ulRe = /<ul\b([^>]*)>([\s\S]*?)<\/ul>/gi;
  const rows = [];
  let um;
  while ((um = ulRe.exec(html)) !== null) {
    const ulBody = um[2];
    if (/<ul\b/i.test(ulBody)) continue;
    const cells = [];
    const liRe = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
    let lm;
    while ((lm = liRe.exec(ulBody)) !== null) {
      const raw = lm[2];
      const aMatch = raw.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
      cells.push({
        tag: 'td',
        text: stripTags(raw),
        raw,
        attrs: lm[1] || '',
        href: aMatch ? extractAttr(aMatch[1], 'href') : '',
        onclick:
          (aMatch ? extractAttr(aMatch[1], 'onclick') : '') ||
          extractAttr(lm[1] || '', 'onclick'),
        linkText: aMatch ? stripTags(aMatch[2]) : '',
      });
    }
    // 칸마다 제 링크와 날짜가 있으면 공고 하나의 칸들이 아니라 공고 여러 건을 늘어놓은 목록이다.
    if (cells.filter((c) => (c.href || c.onclick) && normalizeDate(c.text)).length >= 2) continue;
    if (cells.length >= 3 && cells.length <= 12) {
      const isHeader =
        cells.every((c) => !c.href && !c.onclick) &&
        cells.some((c) => /제목|건명|공고명/.test(c.text)) &&
        cells.some((c) => /등록일|게재일|번호|고시/.test(c.text));
      const hasDataSignal =
        cells.some((c) => Boolean(normalizeDate(c.text))) ||
        cells.some((c) => /제\s*20\d{2}\s*[-–]\s*\d+\s*호/.test(c.text));
      if (isHeader || hasDataSignal) {
        rows.push({
          cells,
          onclick: extractAttr(um[1] || '', 'onclick'),
          isHeader,
        });
      }
    }
  }
  return rows.length >= 2 ? [rows] : [];
}

export function parseNoticeTableHtml(html, options = {}) {
  const tables = extractTables(html);
  const candidateTables = tables.filter(isNoticeTable);

  candidateTables.sort((a, b) => b.length - a.length);

  const results = [];
  for (const rows of candidateTables) {
    const headerRow = rows.find((r) => r.isHeader) || rows[0];
    const colMap = detectColumns(headerRow.cells);
    const startIdx = rows.indexOf(headerRow) + 1;

    for (let i = startIdx; i < rows.length; i++) {
      const row = rows[i];
      if (row.isHeader) continue;
      const item = parseRowHeuristically(row, colMap, options);
      if (item) results.push(item);
    }

    if (results.length > 0) break;
  }

  if (results.length === 0) {
    const ulTables = extractUlTables(html);
    for (const rows of ulTables) {
      const headerRow = rows.find((r) => r.isHeader);
      const colMap = headerRow ? detectColumns(headerRow.cells) : { no: -1, noticeNo: -1, title: -1, dept: -1, date: -1, org: -1 };
      const startIdx = headerRow ? rows.indexOf(headerRow) + 1 : 0;
      for (let i = startIdx; i < rows.length; i++) {
        const row = rows[i];
        if (row.isHeader) continue;
        const item = parseRowHeuristically(row, colMap, options);
        if (item) results.push(item);
      }
      if (results.length > 0) break;
    }
  }

  if (results.length === 0) {
    return parseNoticeListFallback(html, options);
  }

  return results;
}

export function parseDaejeonHubHtml(html, baseUrl, filterGu = '') {
  const items = parseNoticeTableHtml(html, { mode: 'generic', baseUrl });
  if (!filterGu) return items;
  return items.filter((item) => {
    const orgText = `${item.org} ${item.noticeNo} ${item.title}`;
    return orgText.includes(filterGu);
  });
}

export function extractDaejeonHubOrgParam(html, guLabel) {
  const selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  let sm;
  while ((sm = selectRe.exec(html)) !== null) {
    const selectAttrs = sm[1] || '';
    const body = sm[2] || '';
    if (!body.includes('동구') && !body.includes('중구') && !body.includes('유성구')) {
      continue;
    }
    const fieldName = extractAttr(selectAttrs, 'name') || extractAttr(selectAttrs, 'id');
    const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let om;
    while ((om = optRe.exec(body)) !== null) {
      const val = extractAttr(om[1] || '', 'value');
      const text = stripTags(om[2] || '');
      if (text.includes(guLabel) && val) {
        return { fieldName, value: val };
      }
    }
  }
  return null;
}
