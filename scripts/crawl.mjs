import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MUNICIPALITIES, DEFAULT_KEYWORDS, isOtherBoard } from './municipalities.mjs';
import { fillTitles, isCut } from './titles.mjs';
import { fetchPage, encodeEucKrPercent } from './http.mjs';
import { hideSearchWords, maskWords, readShard, writeShard } from './private.mjs';
import { kstDate } from './status.mjs';
import {
  CONTROL_WORD,
  findPageParam,
  findPager,
  findSearchForm,
  isFreshList,
  judgeSearch,
  newestDate,
  searchAll,
} from './search.mjs';
import {
  parseNoticeTableHtml,
  parseDaejeonHubHtml,
  extractDaejeonHubOrgParam,
  matchKeywords,
  decodeHtmlEntities,
  stripTags,
  normalizeDate,
} from './parsers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const DAEJEON_HUB_URL =
  'https://www.daejeon.go.kr/drh/MediaList.do?notiType=NOTI_06&menuSeq=2564';

export const RETENTION_DAYS_GENERAL = 30;
export const MAX_GENERAL_PER_MUNI = 60;
export const RETENTION_DAYS_MATCHED = 1095;
const CONCURRENCY = 12;
const LIST_FALLBACK_PAGES = 5;

const MUNI_LIMIT_MS = 120 * 1000;
const HEDGE_MS = 30 * 1000;
const RUN_LIMIT_MS = 6 * 60 * 1000;
const SEARCH_MAX_PAGES = 6;

function parseArgs(argv) {
  const args = { shard: '', out: '', only: [], retryFrom: '' };
  for (const a of argv) {
    if (a.startsWith('--shard=')) args.shard = a.slice('--shard='.length).trim();
    else if (a.startsWith('--only=')) args.only = a.slice('--only='.length).split(',');
    else if (a.startsWith('--retry-from=')) args.retryFrom = a.slice('--retry-from='.length);
    else if (a.startsWith('--out=')) args.out = a.slice('--out='.length).trim();
  }
  return args;
}

// '제2026-10호'처럼 고시인지 공고인지 적히지 않은 번호는 서로 다른 글이 함께 쓸 수 있어 제목까지 본다.
export function makeNoticeId(muniId, item) {
  const no = item.noticeNo || '';
  const keyBase = /고시|공고/.test(no)
    ? `${muniId}:${no}`
    : `${muniId}:${no || item.date}:${item.title}`;
  const hash = crypto.createHash('sha1').update(keyBase).digest('hex').slice(0, 12);
  return `${muniId}-${hash}`;
}

function buildSaeolFormString({
  seCode,
  pageSize = 30,
  keyword = '',
  charset = 'utf-8',
  keyType = 'B_Subject',
  subCheck = 'Y',
  listGubun = 'A',
  pageIndex = 1,
}) {
  const encode = charset === 'euc-kr' ? encodeEucKrPercent : encodeURIComponent;
  const pairs = [
    ['jndinm', 'OfrNotAncmtEJB'],
    ['context', 'NTIS'],
    ['method', 'selectListOfrNotAncmt'],
    ['methodnm', 'selectListOfrNotAncmtHomepage'],
    ['homepage_pbs_yn', 'Y'],
    ['subCheck', subCheck],
    ['ofr_pageSize', String(pageSize)],
    ['not_ancmt_se_code', seCode],
    ['initValue', keyword ? 'N' : 'Y'],
    ['countYn', 'Y'],
    ['pageIndex', String(pageIndex)],
    ['list_gubun', listGubun],
  ];

  if (keyword) {
    pairs.push(['Key', keyType]);
    pairs.push(['temp', keyword]);
    if (keyType === 'B_Content') {
      pairs.push(['not_ancmt_cn', keyword]);
    } else {
      pairs.push(['not_ancmt_sj', keyword]);
    }
  }

  return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encode(v)}`).join('&');
}

const SAEOL_PATH = '/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do';

/** 사람이 열어 볼 목록 주소. 방금 목록을 준 조건 그대로 적는다. */
export function saeolListPage(origin, { variant, seCode }) {
  return `${origin}${SAEOL_PATH}?${buildSaeolFormString({ ...variant, seCode, pageSize: 20 })}`;
}

const SAEOL_VARIANTS = [
  { subCheck: 'Y', listGubun: 'A' },
  { subCheck: 'N', listGubun: 'A' },
  { subCheck: 'N', listGubun: '' },
];
const BLOCKED_NOTE = '지자체 보안장비가 접속을 막음';
const isBlockedPage = (html) =>
  html.length < 5000 && /웹방화벽|Web firewall|보안정책에 (위배|의해)|errorDeny/i.test(html);
const SAEOL_PAGE_SIZE = 40;
const SAEOL_MAX_PAGES = 6;

async function requestSaeol(ctx, opts) {
  const { protocol, host, cookies } = ctx;
  const actionUrl = `${protocol}://${host}${SAEOL_PATH}`;
  const charset = opts.charset || 'utf-8';
  const res = await fetchPage(actionUrl, {
    method: 'POST',
    body: buildSaeolFormString({ pageSize: SAEOL_PAGE_SIZE, ...opts, charset }),
    cookies,
    headers: {
      'Content-Type': `application/x-www-form-urlencoded; charset=${
        charset === 'euc-kr' ? 'EUC-KR' : 'UTF-8'
      }`,
    },
  });
  if (isBlockedPage(res.html)) throw new Error(BLOCKED_NOTE);
  if (!res.ok) throw new Error(`HTTP ${res.statusCode}`);
  return {
    charset: res.charset || 'utf-8',
    items: parseNoticeTableHtml(res.html, {
      mode: 'saeol',
      host,
      protocol,
      seCode: opts.seCode,
      baseUrl: actionUrl,
    }),
  };
}

async function searchSaeol(ctx, list, keywords) {
  const charsets = [...new Set([list.charset, 'utf-8', 'euc-kr'])];
  const variants = [
    list.variant,
    ...SAEOL_VARIANTS.filter(
      (v) => v.subCheck !== list.variant.subCheck || v.listGubun !== list.variant.listGubun
    ),
  ];
  const cutoff = new Date(Date.now() - RETENTION_DAYS_MATCHED * 86400 * 1000)
    .toISOString()
    .slice(0, 10);

  let last = { ok: false, reason: '검색 실패', items: [] };
  const kept = [];
  for (const variant of variants) {
    for (const charset of charsets) {
      const query = async (word) => {
        const rows = [];
        for (let page = 1; page <= SAEOL_MAX_PAGES; page++) {
          const { items } = await requestSaeol(ctx, {
            ...variant,
            seCode: list.seCode,
            keyword: word,
            charset,
            pageIndex: page,
          });
          rows.push(...items);
          const oldest = items.at(-1)?.date || '';
          if (word === CONTROL_WORD || items.length < SAEOL_PAGE_SIZE || oldest < cutoff) break;
          if (judgeSearch(items, list.items, word).verdict !== 'ok') break;
        }
        return rows;
      };
      last = await searchAll(query, keywords, list.items);
      kept.push(...last.items);
      if (last.ok) return { ...last, items: kept };
    }
  }
  return { ...last, items: kept };
}

async function listSaeol(ctx, src, errors) {
  const seCode = src.seCode || '01,02,03,04,05,06';
  const attempts = [
    { variant: SAEOL_VARIANTS[0], seCode },
    { variant: SAEOL_VARIANTS[1], seCode },
    { variant: SAEOL_VARIANTS[2], seCode: '01,04,07' },
    { variant: SAEOL_VARIANTS[0], seCode: '01,04' },
    { variant: SAEOL_VARIANTS[0], seCode: '01' },
  ];
  let stale = null;
  let narrowed = false;
  for (let i = 0; i < attempts.length; i++) {
    const at = attempts[i];
    try {
      const { items, charset } = await requestSaeol(ctx, { ...at.variant, seCode: at.seCode });
      if (items.length > 0) {
        const list = { ...at, items, charset };
        if (isFreshList(items)) return list;
        stale ||= list;
        continue;
      }
      errors.push(`${ctx.host} [se=${at.seCode}] 0 rows`);
    } catch (err) {
      errors.push(`${ctx.protocol}://${ctx.host} (${err.message})`);
      // 여섯 종류를 한꺼번에 물으면 막고 고시·공고만 물으면 여는 곳이 있어, 막히면 그 둘만 한 번 더 묻는다.
      if (err.message === BLOCKED_NOTE && !narrowed) {
        narrowed = true;
        attempts.splice(0, attempts.length, at, { variant: SAEOL_VARIANTS[0], seCode: '01,04' });
        continue;
      }
      if (!/^HTTP /.test(err.message)) throw err;
    }
  }
  if (stale) return stale;

  const subUrl = `${ctx.protocol}://${ctx.host}/emwp/jsp/ofr/OfrNotAncmtLSub.jsp?not_ancmt_se_code=01,04&epcCheck=Y`;
  const res = await fetchPage(subUrl, { cookies: ctx.cookies, followClientRedirects: true });
  const items = res.ok
    ? parseNoticeTableHtml(res.html, {
        mode: 'saeol',
        host: ctx.host,
        protocol: ctx.protocol,
        seCode: '01,04',
        baseUrl: res.url,
      })
    : [];
  return items.length > 0
    ? { variant: SAEOL_VARIANTS[1], seCode: '01,04', items, charset: res.charset || 'utf-8' }
    : null;
}

async function fetchSaeolSource(src, keywords, keep) {
  const errors = [];
  for (const protocol of [src.protocol || 'https', ...(src.fallbackProtocols || [])]) {
    const ctx = { protocol, host: src.host, cookies: new Map() };
    try {
      const list = await listSaeol(ctx, src, errors);
      if (!list) continue;
      const endpoint = saeolListPage(`${protocol}://${src.host}`, list);
      keep(list.items, endpoint);
      if (!isFreshList(list.items)) return { items: list.items, endpoint, search: null };
      const search = await searchSaeol(ctx, list, keywords);
      return { items: [...list.items, ...search.items], endpoint, search };
    } catch (err) {
      if (/ENOTFOUND|EAI_AGAIN|Connect timeout/.test(err.message)) {
        errors.push(err.message);
        break;
      }
    }
  }
  throw new Error([...new Set(errors)].join(' | '));
}

function detectCmsSearchParam(html = '') {
  const candidates = [
    'q_searchVal',
    'searchKeyword',
    'searchKrwd',
    'searchWrd',
    'searchWord',
    'srchKeyword',
    'keyword',
    'srchWord',
    'title',
  ];
  for (const name of candidates) {
    if (new RegExp(`name\\s*=\\s*["']${name}["']`, 'i').test(html)) {
      return name;
    }
  }
  return '';
}

function extractPrioritizedIframes(html = '', baseUrl = '') {
  const iframes = [];
  const re = /<iframe\b[^>]*src\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = decodeHtmlEntities(m[1]).trim();
    if (!raw || /^about:|^javascript:/i.test(raw)) continue;
    if (/googletagmanager|youtube|vimeo|naver\.com\/.*map|kakao/i.test(raw)) continue;
    try {
      const abs = new URL(raw, baseUrl).toString();
      let score = 1;
      if (/OfrAction|OfrNotAncmt|eminwon|saeol|SAPGosi/i.test(abs)) score += 10;
      else if (/gosi|notice|board|bbs|list/i.test(abs)) score += 5;
      iframes.push({ url: abs, score });
    } catch {
    }
  }
  return iframes.sort((a, b) => b.score - a.score).map((x) => x.url);
}

async function openBoard(url, mode, cookies, keywords, keep) {
  const res = await fetchPage(url, { cookies, followClientRedirects: true });
  if (isBlockedPage(res.html)) throw new Error(BLOCKED_NOTE);
  if (!res.ok) throw new Error(`HTTP ${res.statusCode} from ${url}`);
  const items = parseNoticeTableHtml(res.html, { mode, baseUrl: res.url });
  if (items.length > 0) return { kind: 'board', items, url: res.url, html: res.html, charset: res.charset, mode };

  for (const iframeUrl of extractPrioritizedIframes(res.html, res.url).slice(0, 3)) {
    try {
      const u = new URL(iframeUrl);
      if (/OfrAction|OfrNotAncmt/i.test(iframeUrl)) {
        const result = await fetchSaeolSource(
          {
            host: u.host,
            protocol: u.protocol.replace(':', ''),
            seCode: u.searchParams.get('not_ancmt_se_code') || undefined,
          },
          keywords,
          keep
        );
        return { kind: 'done', result };
      }
      const inner = await fetchPage(iframeUrl, { cookies, followClientRedirects: true });
      if (!inner.ok) continue;
      const rows = parseNoticeTableHtml(inner.html, { mode: 'generic', baseUrl: inner.url });
      if (rows.length > 0) {
        return {
          kind: 'board',
          items: rows,
          url: inner.url,
          html: inner.html,
          charset: inner.charset,
          mode: 'generic',
        };
      }
    } catch {
    }
  }
  throw new Error(`0 rows parsed from ${url}`);
}

async function readResultPages(board, word, send) {
  const rows = [];
  const seen = new Set();
  const cutoff = new Date(Date.now() - RETENTION_DAYS_MATCHED * 86400 * 1000)
    .toISOString()
    .slice(0, 10);
  let pageParam = '';
  for (let n = 1; n <= SEARCH_MAX_PAGES; n++) {
    const res = await send(pageParam ? [[pageParam, String(n)]] : []);
    if (!res.ok) throw new Error(`HTTP ${res.statusCode}`);
    const page = parseNoticeTableHtml(res.html, { mode: board.mode, baseUrl: res.url }).filter(
      (it) => {
        const key = `${it.date}|${it.noticeNo}|${it.title}|${it.url}`;
        return !seen.has(key) && seen.add(key);
      }
    );
    rows.push(...page);
    if (n === 1) pageParam = findPageParam(res.html);
    if (!pageParam || page.length === 0 || word === CONTROL_WORD) break;
    if ((page.at(-1).date || '') < cutoff) break;
    if (n === 1 && judgeSearch(page, board.items, word).verdict !== 'ok') break;
  }
  return rows;
}

function boardQueries(board, searchParam, cookies) {
  const queries = [];
  const headers = { Referer: board.url };
  const withPairs = (base, pairs) => {
    const u = new URL(base);
    const own = new Set(pairs.map(([k]) => k));
    u.search = encodePairs(
      [...[...u.searchParams].filter(([k]) => !own.has(k)), ...pairs],
      board.charset
    );
    return u.toString();
  };
  const form = findSearchForm(board.html, board.url);
  if (form) {
    queries.push((word) =>
      readResultPages(board, word, (more) => {
        const own = new Set(more.map(([k]) => k));
        const pairs = [...form.params.filter(([k]) => !own.has(k)), [form.field, word], ...more];
        return form.method === 'POST'
          ? fetchPage(form.action, {
              method: 'POST',
              body: encodePairs(pairs, board.charset),
              cookies,
              headers,
            })
          : fetchPage(withPairs(form.action, pairs), { cookies, headers });
      })
    );
  }
  const param = searchParam || detectCmsSearchParam(board.html);
  if (param) {
    queries[searchParam ? 'unshift' : 'push']((word) =>
      readResultPages(board, word, (more) => {
        const pairs = [[param, word], ...more];
        if (board.mode === 'chungnam-sap') pairs.push(['searchType', 'subject'], ['s_title', word]);
        return fetchPage(withPairs(board.url, pairs), { cookies, followClientRedirects: true });
      })
    );
  }
  return queries;
}

function encodePairs(pairs, charset) {
  const enc = charset === 'euc-kr' ? encodeEucKrPercent : encodeURIComponent;
  return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${enc(v)}`).join('&');
}

/** 고시만 담은 게시판이면 일반공고만 담은 짝 게시판의 주소 */
export function siblingBoard(url, items) {
  if (!/\/saeol\/gosi\/list\.do/.test(url)) return '';
  const u = new URL(url);
  if (u.searchParams.get('seCode') === '04') return '';
  if (items.length === 0 || !items.every((it) => /고시\s*제/.test(it.noticeNo))) return '';
  u.searchParams.set('seCode', '04');
  return u.toString();
}

async function readBoard(url, options) {
  const got = await readOneBoard(url, options);
  const sibling = siblingBoard(got.endpoint, got.firstPage || []);
  if (!sibling) return got;
  const keep = (items) => options.keep([...got.items, ...items], got.endpoint);
  try {
    const more = await readOneBoard(sibling, { ...options, keep });
    return {
      items: [...got.items, ...more.items],
      endpoint: got.endpoint,
      search: got.search?.ok && more.search && !more.search.ok ? more.search : got.search,
    };
  } catch (err) {
    return { ...got, search: { ok: false, reason: `공고 게시판을 읽지 못함(${err.message})` } };
  }
}

async function readOneBoard(url, { mode = 'generic', searchParam = '', keywords, keep }) {
  const cookies = new Map();
  const board = await openBoard(url, mode, cookies, keywords, keep);
  if (board.kind === 'done') return board.result;
  const endpoint = board.url;
  keep(board.items, endpoint);
  if (!isFreshList(board.items)) return { items: board.items, endpoint, search: null };

  let search = { ok: false, reason: '검색창을 찾지 못함', items: [] };
  const extra = [];
  for (const query of boardQueries(board, searchParam, cookies)) {
    search = await searchAll(query, keywords, board.items);
    extra.push(...search.items);
    if (search.ok) break;
  }

  if (!search.ok) {
    const pageUrl = findPager(board.html, board.url);
    for (let n = 2; pageUrl && n <= LIST_FALLBACK_PAGES; n++) {
      try {
        const res = await fetchPage(pageUrl(n), { cookies });
        const rows = res.ok ? parseNoticeTableHtml(res.html, { mode, baseUrl: res.url }) : [];
        if (rows.length === 0) break;
        extra.push(...rows);
      } catch {
        break;
      }
    }
  }
  return { items: [...board.items, ...extra], firstPage: board.items, endpoint, search };
}

async function fetchGenericSource(src, keywords, keep) {
  return readBoard(src.url, {
    mode: src.type === 'chungnam-sap' ? 'chungnam-sap' : 'generic',
    searchParam: src.searchParam,
    keywords,
    keep,
  });
}

const siteOf = (host) => host.split('.').slice(-3).join('.').replace(/^(?:www|eminwon)\./, '');
const isSameSite = (a, b) => siteOf(new URL(a).host) === siteOf(new URL(b).host);

/** 공고 목록으로 볼 만한지. 메뉴 경로·부서 이름 따위를 제목으로 잘못 읽은 것을 가려낸다. */
export function looksLikeNotices(items) {
  if (items.length === 0) return false;
  const word = /고시|공고|공람|열람|안내|모집|결정|인가|처분|송달|채용|통지|허가|신청|예고|알림|결과|촉구|말소|폐업|지정|해제/;
  const good = items.filter((it) => !/\S > \S/.test(it.title) && (it.noticeNo || word.test(it.title)));
  const titles = new Set(items.map((it) => it.title));
  return good.length >= items.length * 0.6 && titles.size >= items.length * 0.4;
}

/** 고시공고 게시판답게 자주 올라오는지. 위원 모집처럼 뜸한 게시판을 가려낸다. */
export function isBusyBoard(items, today = kstDate()) {
  const since = new Date(Date.parse(today) - 45 * 86400 * 1000).toISOString().slice(0, 10);
  return items.filter((it) => it.date >= since).length >= 5;
}

export function findBoardLinks(html, baseUrl) {
  const scored = new Map();
  const add = (abs, score) => {
    if (!scored.has(abs) || scored.get(abs) < score) scored.set(abs, score);
  };
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeHtmlEntities(m[1]).trim();
    const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, '');
    const boardUrl = /saeolGosi|selectEminwon|saeallOfr|eMinwonList|selectGosiList|saeol\/gosi|gosi\/list|OfrNotAncmt|OfrAction/i;
    if (!/고시|공고/.test(text) && !boardUrl.test(href)) continue;
    if (!href || /^javascript:/i.test(href) || href.startsWith('#')) continue;
    if (/입찰|채용|시험|계약|공지사항|분묘|유관기관|타기관|입법예고|질의|행정처분|아파트|특별공급|지구단위/.test(text)) continue;
    let abs;
    try {
      abs = new URL(href, baseUrl).toString();
    } catch {
      continue;
    }
    if (!isSameSite(abs, baseUrl) || isOtherBoard(abs) || /\/\/council\.|\/search\b|search\.|[?&]sstring=/i.test(abs)) continue;
    let score = 1;
    if (/^「?(고시|공고)[/·,.및]?(공고|고시)(더보기|바로가기)?」?$/.test(text)) score += 10;
    else if (/고시[/·]?공고|공고[/·]?고시/.test(text)) score += 6;
    else if (/고시/.test(text) && text.length <= 10) score += 2;
    if (boardUrl.test(abs)) score += 4;
    else if (/gosi|announce/i.test(abs)) score += 2;
    if (/view\.do|mode=V\b|nttId=|selectBoardArticle/i.test(abs)) score -= 5;
    add(abs, score);
    if (/view\.do/i.test(abs) && /gosi|saeol|eminwon/i.test(abs)) {
      add(abs.replace(/view\.do.*$/i, 'list.do'), score + 7);
    }
  }
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u);
}

export function findMainLinks(html, baseUrl) {
  const site = (h) => h.split('.').slice(-3).join('.');
  const out = new Set();
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const u = new URL(decodeHtmlEntities(m[1]), baseUrl);
      if (site(u.host) !== site(new URL(baseUrl).host)) continue;
      if (/^\/((www|kor|portal|kr|home)\/)?(index|main)\.\w+$/i.test(u.pathname) && u.href !== baseUrl) {
        out.add(u.origin + u.pathname);
      }
    } catch {
    }
  }
  return [...out].sort((a, b) => /\/www\.|\/www\//.test(b) - /\/www\.|\/www\//.test(a)).slice(0, 2);
}

async function fetchHomepageDiscoverSource(src, keywords, keep) {
  const home = await fetchPage(src.url, { followClientRedirects: true });
  if (isBlockedPage(home.html)) throw new Error(BLOCKED_NOTE);
  if (!home.ok) throw new Error(`Homepage HTTP ${home.statusCode} from ${src.url}`);
  let links = findBoardLinks(home.html, home.url);

  for (const main of links.length === 0 ? findMainLinks(home.html, home.url) : []) {
    const page = await fetchPage(main, { followClientRedirects: true });
    links = page.ok ? findBoardLinks(page.html, page.url) : [];
    if (links.length > 0) break;
  }

  const tried = [];
  let best = null;
  for (const cand of links.slice(0, 4)) {
    try {
      let found = null;
      const got = await readBoard(cand, {
        keywords,
        keep: (items, url) => {
          found ||= items;
          if (looksLikeNotices(items) && isBusyBoard(items)) keep(items, url);
        },
      });
      const list = found || got.items;
      if (!looksLikeNotices(list) || !isBusyBoard(list)) {
        tried.push(`${cand} 은 공고 목록이 아님`);
        continue;
      }
      if (gradeOf(got) === 'ok') return got;
      best ||= got;
    } catch (err) {
      tried.push(err.message);
    }
  }
  if (best) return best;
  throw new Error(`Homepage discover found 0 notice rows (${tried.slice(0, 2).join(', ')})`);
}

export function gradeOf({ items, search }) {
  if (!isFreshList(items)) return 'stale';
  return search?.ok ? 'ok' : 'partial';
}

let daejeonHubCachePromise = null;
function getDaejeonHubHtml() {
  if (!daejeonHubCachePromise) {
    daejeonHubCachePromise = fetchPage(DAEJEON_HUB_URL).catch((err) => ({
      ok: false,
      error: err.message,
      html: '',
      url: DAEJEON_HUB_URL,
    }));
  }
  return daejeonHubCachePromise;
}

async function fetchDaejeonHubForDistrict(filterGu, keywords) {
  const baseHub = await getDaejeonHubHtml();
  if (!baseHub.ok) {
    throw new Error(baseHub.error || `HTTP ${baseHub.statusCode}`);
  }

  const orgParam = extractDaejeonHubOrgParam(baseHub.html, filterGu);
  let collected = [];
  let hubSearch = { ok: false, reason: '검색 확인 못 함', items: [] };
  let endpoint = DAEJEON_HUB_URL;

  if (orgParam && orgParam.fieldName) {
    const urlObj = new URL(DAEJEON_HUB_URL);
    urlObj.searchParams.set(orgParam.fieldName, orgParam.value);
    endpoint = urlObj.toString();

    const res = await fetchPage(endpoint);
    if (res.ok) {
      collected.push(...parseDaejeonHubHtml(res.html, res.url, filterGu));
    }

    const search = await searchAll(
      async (kw) => {
          const kwUrl = new URL(endpoint);
          kwUrl.searchParams.set('searchKeyword', kw);
          kwUrl.searchParams.set('searchWord', kw);
          const kwRes = await fetchPage(kwUrl.toString());
          if (!kwRes.ok) throw new Error(`HTTP ${kwRes.statusCode}`);
          return parseDaejeonHubHtml(kwRes.html, kwRes.url, filterGu);
      },
      keywords,
      collected
    );
    collected.push(...search.items);
    hubSearch = search;
  } else {
    collected = parseDaejeonHubHtml(baseHub.html, baseHub.url, filterGu);
  }

  if (collected.length === 0) {
    throw new Error(`0 rows for ${filterGu} in Daejeon hub`);
  }
  return { items: collected, endpoint, search: hubSearch };
}

export function parseDamyangJson(text) {
  const list = JSON.parse(text)?.RSLT_DATA?.searchList?.dataMap || [];
  return list.map((r) => ({
    noticeNo: String(r.col2 || '').trim(),
    title: decodeHtmlEntities(String(r.col3 || '')).trim(),
    department: String(r.col4 || '').trim(),
    date: normalizeDate(r.col5),
    url: `https://www.damyang.go.kr/eminwon/searchDetail?notAncmtMgtNo=${r.col0}&domainId=DOM_0000001&menuCd=DOM_000000190001002001&contentsSid=1&listType=01,02,03,04`,
  }));
}

async function fetchDamyangSource(src, keywords, keep) {
  const askPage = async (word, listGubun, page) => {
    const u = new URL('/eminwon/getSearchList', src.url);
    u.search = new URLSearchParams({
      listType: '01,02,03,04',
      listGubun,
      searchKey: 'B_Subject',
      searchVal: word,
      ROW_CNT: '10',
      BEGIN_ROW_IDX: String((page - 1) * 10 + 1),
      CUR_PAGE_IDX: String(page),
    }).toString();
    const res = await fetchPage(u.toString(), {
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: src.url },
    });
    if (!res.ok) throw new Error(`HTTP ${res.statusCode}`);
    return parseDamyangJson(res.html);
  };
  const ask = async (word) => {
    const pages = word && word !== CONTROL_WORD ? SEARCH_MAX_PAGES : 1;
    const lists = await Promise.all(
      ['', 'Y'].map(async (listGubun) => {
        const rows = [];
        for (let page = 1; page <= pages; page++) {
          const got = await askPage(word, listGubun, page);
          rows.push(...got);
          if (got.length < 10) break;
        }
        return rows;
      })
    );
    return lists.flat().sort((a, b) => b.date.localeCompare(a.date));
  };
  const items = await ask('');
  keep(items, src.url);
  const search = await searchAll(ask, keywords, items);
  return { items: [...items, ...search.items], endpoint: src.url, search };
}

/** 새 글부터 주는 게시판: 첫 쪽을 남기고 낱말마다 찾는다. ask(낱말, 쪽)은 {rows, more}를 준다. */
async function readPagedBoard(url, ask, keywords, keep) {
  const query = async (word) => {
    const pages = word && word !== CONTROL_WORD ? SEARCH_MAX_PAGES : 1;
    const rows = [];
    for (let page = 1; page <= pages; page++) {
      const got = await ask(word, page);
      rows.push(...got.rows);
      if (!got.more) break;
    }
    return rows;
  };
  const items = await query('');
  keep(items, url);
  const search = await searchAll(query, keywords, items);
  return { items: [...items, ...search.items], endpoint: url, search };
}

async function askJson(url, opts = {}) {
  const res = await fetchPage(url, opts);
  if (isBlockedPage(res.html)) throw new Error(BLOCKED_NOTE);
  if (!res.ok) throw new Error(`HTTP ${res.statusCode}`);
  return JSON.parse(res.html);
}

/** 날짜가 비어 있는 것은 옛 누리집에서 옮긴 묵은 공고라 뺀다. */
export function parseYeonggwangJson(json) {
  const list = (json?.data?.paginationInfo?.content || []).filter((r) => normalizeDate(r.ntceBeginDt));
  return list.map((r) => ({
    noticeNo: String(r.ancmtNo || '').trim(),
    title: decodeHtmlEntities(String(r.title || '')).trim(),
    department: String(r.chargerDeptNm || '').trim(),
    date: normalizeDate(r.ntceBeginDt),
    url: `https://www.yeonggwang.go.kr/www/bbs/${r.bbsSeq}/${r.postSeq}`,
  }));
}

function fetchYeonggwangSource(src, keywords, keep) {
  const size = 20;
  const ask = async (word, page) => {
    const u = new URL('/api/bbs/post/page', src.url);
    u.search = new URLSearchParams({
      bbsSeq: '11',
      page: String(page - 1),
      size: String(size),
      ...(word ? { keyword: word } : {}),
    }).toString();
    const rows = parseYeonggwangJson(await askJson(u.toString()));
    return { rows, more: rows.length === size };
  };
  return readPagedBoard(src.url, ask, keywords, keep);
}

export function parseChuncheonJson(json) {
  return (json?.noticeList || []).map((r) => ({
    noticeNo: String(r.notAncmtRegNo || '').trim(),
    title: decodeHtmlEntities(String(r.notAncmtSj || '')).trim(),
    department: String(r.depNm || '').trim(),
    date: normalizeDate(r.pbsHopYmd),
    url: `https://www.chuncheon.go.kr/cityhall/administrative-info/notice-info/notice-announcement/view/?notAncmtMgtNo=${r.notAncmtMgtNo}`,
  }));
}

function fetchChuncheonSource(src, keywords, keep) {
  const ask = async (word, page) => {
    const u = new URL('/_chuncheon/noticeList.do', src.url);
    u.search = new URLSearchParams({ pageIndex: String(page), searchWrd: word, searchCnd: 'SJ' }).toString();
    const json = await askJson(u.toString(), { headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: src.url } });
    const rows = parseChuncheonJson(json);
    return { rows, more: rows.length > 0 && page * 10 < Number(json.total) };
  };
  return readPagedBoard(src.url, ask, keywords, keep);
}

export function parseGyeonggiJson(json) {
  return (json?.items || []).map((r) => ({
    noticeNo: '',
    title: decodeHtmlEntities(String(r.SUBJECT || '')).trim(),
    department: String(r.WRITER || '').trim(),
    date: normalizeDate(r.WRITE_DATE2),
    url: `https://www.gg.go.kr/bbs/boardView.do?bIdx=${r.B_IDX}&bsIdx=469&menuId=1547`,
  }));
}

function fetchGyeonggiSource(src, keywords, keep) {
  const size = 50;
  const ask = async (word, page) => {
    const json = await askJson(new URL('/ajax/board/getList.do', src.url).toString(), {
      method: 'POST',
      body: new URLSearchParams({
        bsIdx: '469',
        menuId: '1547',
        offset: String((page - 1) * size),
        limit: String(size),
        ...(word ? { keyfield: 'SUBJECT', keyword: word } : {}),
      }).toString(),
      headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: src.url },
    });
    const rows = parseGyeonggiJson(json);
    return { rows, more: page * size < Number(json.total) };
  };
  return readPagedBoard(src.url, ask, keywords, keep);
}

const SOURCE_READERS = {
  yeonggwang: fetchYeonggwangSource,
  gyeonggi: fetchGyeonggiSource,
  chuncheon: fetchChuncheonSource,
  damyang: fetchDamyangSource,
  saeol: fetchSaeolSource,
  'daejeon-hub': (src, keywords) => fetchDaejeonHubForDistrict(src.filterGu, keywords),
  'homepage-discover': fetchHomepageDiscoverSource,
};

function withLimit(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timeout: 시간 한도를 넘음')), Math.max(0, ms));
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** 상세 화면에 적힌 등록일. */
export function detailDate(html = '') {
  const m = stripTags(html).match(/(?:등록일자?|작성일자?|게시일자?|게재일자?|고시일자?|공고일자?)\s*[:：]?\s*(20\d{2}\s*[.\-/년]\s*\d{1,2}\s*[.\-/월]\s*\d{1,2})/);
  return m ? normalizeDate(m[1]) : '';
}

/** 목록에 날짜가 없는 공고는 상세 화면에서 등록일을 읽는다. 못 읽었는데 공고번호가 지난해 것이면 뺀다. */
async function fillDates(items, listUrl, until) {
  const jobs = [...new Set(items.filter((i) => !i.date && i.url && i.url !== listUrl).map((i) => i.url))].slice(0, 60);
  const dates = new Map();
  const work = async () => {
    while (jobs.length > 0 && Date.now() < until) {
      const url = jobs.shift();
      try {
        const { html } = await fetchPage(url, { timeoutMs: Math.min(10000, Math.max(1000, until - Date.now())) });
        dates.set(url, detailDate(html));
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  const thisYear = kstDate().slice(0, 4);
  return items
    .map((i) => (i.date ? i : { ...i, date: dates.get(i.url) || '' }))
    .filter((i) => i.date || (String(i.noticeNo || '').match(/(20\d{2})\s*-/)?.[1] ?? thisYear) >= thisYear);
}

/** 지자체의 공고 서버 대신 읽는 곳. 이것만 읽혔으면 재수집 때 원래 서버를 다시 읽는다. */
export const isSubstitute = (src) => src.type === 'homepage-discover' || src.type === 'daejeon-hub';

/** 제목이 잘린 공고 가운데 이번에 온전한 제목을 읽을 것. 채운 제목은 합칠 때 남으므로 수집마다 다른 것을 고른다. */
function someCut(notices) {
  const cut = notices.filter((n) => isCut(n.title));
  const newest = [...cut].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const rest = cut.filter((n) => !newest.includes(n)).sort(() => Math.random() - 0.5);
  return [...newest, ...rest.slice(0, 15)];
}

export async function crawlMunicipality(muni, keywords) {
  const startedAt = Date.now();
  const collected = [];
  const errors = [];
  let grade = 'error';
  let fallback = false;
  let endpoint = '';
  let note = '';
  const rank = { error: 0, stale: 1, partial: 2, ok: 3 };
  const accept = (got, src) => {
    collected.push(...got.items);
    const g = gradeOf(got);
    const better = rank[g] > rank[grade] || (g === grade && fallback && !isSubstitute(src));
    if (!better) return;
    grade = g;
    fallback = isSubstitute(src);
    endpoint = got.endpoint;
    note =
      g === 'stale'
        ? `게시판이 ${newestDate(got.items) || '날짜 없음'}에서 멈춰 있음`
        : g === 'partial'
          ? `낱말 검색은 확인 못 함 | ${got.search?.reason || ''}`
          : '';
  };
  const isBoard = (s) => s.type === 'generic-table' || s.type === 'chungnam-sap';

  let ownListed = false;
  const readSource = async (src) => {
    if (Date.now() - startedAt > MUNI_LIMIT_MS) return;
    let list = null;
    const keep = (items, url) => {
      if (src.type !== 'homepage-discover') ownListed = true;
      list = { items, endpoint: url, search: { ok: false, reason: '검색이 시간 안에 끝나지 않음' } };
    };
    try {
      const got = await withLimit(
        (SOURCE_READERS[src.type] || fetchGenericSource)(src, keywords, keep),
        startedAt + MUNI_LIMIT_MS - Date.now()
      );
      accept(got, src);
    } catch (err) {
      errors.push(err.message);
      // 목록은 읽었는데 낱말 검색이 오래 걸려 끊긴 것이면 읽은 목록이라도 쓴다.
      if (list) accept(list, src);
    }
  };

  const own = muni.sources.filter((s) => s.type !== 'homepage-discover');
  const discover = muni.sources.find((s) => s.type === 'homepage-discover');
  const readOwn = async () => {
    for (let i = 0; i < own.length; i++) {
      const more = own[i].alwaysSupplement || (isBoard(own[i]) && isBoard(own[i - 1] || {}));
      if (grade === 'ok' && !fallback && !more) continue;
      await readSource(own[i]);
    }
  };
  // 정해 둔 게시판이 늦으면 다 기다리지 않고 누리집에서도 게시판을 함께 찾는다.
  let ownDone = false;
  const reading = readOwn().finally(() => (ownDone = true));
  if (discover) {
    await withLimit(reading, HEDGE_MS).catch(() => {});
    if (grade !== 'ok') await readSource(discover);
  }
  // 정해 둔 게시판이 목록이라도 열렸으면 검색이 끝날 때까지 기다린다.
  if (ownDone || ownListed || grade !== 'ok') await reading;

  const dated = await fillDates(collected, endpoint, startedAt + MUNI_LIMIT_MS);
  const durationMs = Date.now() - startedAt;

  const seen = new Map();
  const nowIso = new Date().toISOString();
  for (const raw of dated) {
    const id = makeNoticeId(muni.id, raw);
    const matchedKeywords = noticeKeywords(raw, keywords);
    if (!seen.has(id)) {
      seen.set(id, {
        id,
        region: muni.region,
        municipalityId: muni.id,
        municipality: muni.name,
        tier: muni.tier,
        noticeNo: raw.noticeNo || '',
        title: raw.title,
        department: raw.department || '',
        date: raw.date || kstDate(),
        ...(raw.date ? {} : { dateUnknown: true }),
        url: hideSearchWords(raw.url || muni.homepage, keywords),
        matchedKeywords,
        ...(raw.viaKeywords ? { viaKeywords: raw.viaKeywords } : {}),
        firstSeenAt: nowIso,
      });
    }
  }

  const notices = [...seen.values()];
  await fillTitles(someCut(notices), {
    limitMs: Math.min(8000, startedAt + MUNI_LIMIT_MS - Date.now()),
    workers: 2,
  });
  const matchedCount = notices.filter((n) => n.matchedKeywords.length > 0).length;

  const errorText = errors.join(' ; ');
  const friendlyError =
    grade === 'ok' || grade === 'partial'
      ? note
      : note
        ? [note, errorText].filter(Boolean).join(' | ')
        : errorText.includes(BLOCKED_NOTE)
          ? `${BLOCKED_NOTE} | ${errorText}`
          : /[Tt]imeout|socket hang up|ECONNRESET/.test(errorText)
            ? `접속이 안 됨 (해외 접속 차단일 수 있음) | ${errorText}`
            : `게시판을 읽지 못함 | ${errorText}`;

  return {
    sourceStatus: {
      id: muni.id,
      region: muni.region,
      shard: muni.shard,
      name: muni.name,
      tier: muni.tier,
      homepage: muni.homepage,
      status: grade === 'stale' ? 'error' : grade,
      searchChecked: grade === 'ok',
      ...(fallback ? { fallback } : {}),
      count: notices.length,
      matchedCount,
      endpoint: hideSearchWords(endpoint || muni.homepage, keywords),
      durationMs,
      error: maskWords(friendlyError, keywords),
    },
    notices,
  };
}

function noticeKeywords(n, keywords) {
  const found = matchKeywords(`${n.title} ${n.noticeNo}`, keywords);
  const via = (n.viaKeywords || []).filter((k) => keywords.includes(k) && !found.includes(k));
  return [...found, ...via];
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, next));
  return results;
}

export function isWithinDays(dateStr, days, nowMs) {
  if (!dateStr) return true;
  const parsed = Date.parse(dateStr);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed <= days * 86400 * 1000;
}

export function pruneAndSortNotices(mergedMap, keywords, nowMs = Date.now()) {
  const matchedList = [];
  const generalByMuni = new Map();

  for (const n of mergedMap.values()) {
    const recomputedMatches = noticeKeywords(n, keywords);
    n.matchedKeywords = recomputedMatches;
    if (recomputedMatches.length > 0) {
      if (isWithinDays(n.date, RETENTION_DAYS_MATCHED, nowMs)) {
        matchedList.push(n);
      }
    } else {
      const retentionDays = n.sourceTag === 'eum' ? RETENTION_DAYS_MATCHED : RETENTION_DAYS_GENERAL;
      if (isWithinDays(n.date, retentionDays, nowMs)) {
        const arr = generalByMuni.get(n.municipalityId) || [];
        arr.push(n);
        generalByMuni.set(n.municipalityId, arr);
      }
    }
  }

  const generalList = [];
  for (const arr of generalByMuni.values()) {
    arr.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    generalList.push(...arr.slice(0, MAX_GENERAL_PER_MUNI));
  }

  const finalNotices = [...matchedList, ...generalList];
  finalNotices.sort((a, b) => {
    const cmpDate = (b.date || '').localeCompare(a.date || '');
    if (cmpDate !== 0) return cmpDate;
    const cmpMatch = b.matchedKeywords.length - a.matchedKeywords.length;
    if (cmpMatch !== 0) return cmpMatch;
    return (b.firstSeenAt || '').localeCompare(a.firstSeenAt || '');
  });

  return finalNotices;
}

/** 다시 읽을 곳: 못 읽은 곳과, 늘 읽던 게시판이 막혀 홈페이지에서 찾은 게시판으로 대신한 곳 */
export async function listUnread(dir) {
  const read = new Set();
  const names = await fs.readdir(dir, { recursive: true });
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const { sources } = await readShard(path.join(dir, name));
    for (const s of sources) if (s.status === 'ok' && !s.fallback) read.add(s.id);
  }
  return MUNICIPALITIES.map((m) => m.id).filter((id) => !read.has(id));
}

export async function crawlTargets(
  ids = [],
  keywords = DEFAULT_KEYWORDS,
  { shard = '', concurrency = CONCURRENCY, runLimitMs = RUN_LIMIT_MS } = {}
) {
  daejeonHubCachePromise = null;
  const startedAt = Date.now();
  const idSet = ids.length > 0 ? new Set(ids) : null;
  const targets = MUNICIPALITIES.filter(
    (m) => (!shard || m.shard === shard) && (!idSet || idSet.has(m.id))
  );
  if (targets.length === 0) {
    return { updatedAt: new Date().toISOString(), sources: [], notices: [] };
  }

  const runLimit = startedAt + runLimitMs;
  const results = [];
  await runPool(targets, concurrency, async (muni) => {
    if (Date.now() < runLimit) results.push(await crawlMunicipality(muni, keywords));
  });

  return {
    updatedAt: new Date().toISOString(),
    sources: results.map((r) => r.sourceStatus),
    notices: results.flatMap((r) => r.notices),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const startedAt = Date.now();
  const keywords = DEFAULT_KEYWORDS;

  if (args.retryFrom) args.only = await listUnread(path.resolve(ROOT_DIR, args.retryFrom));
  const targets = MUNICIPALITIES.filter(
    (m) =>
      (!args.shard || m.shard === args.shard) &&
      (args.only.length === 0 || args.only.includes(m.id))
  );

  if (targets.length === 0) {
    if (args.retryFrom) {
      console.log('[gongomonitor] 다시 읽을 지자체 없음');
      return;
    }
    throw new Error(`No municipalities matched shard "${args.shard}"`);
  }

  console.log(
    `[gongomonitor] Starting crawl${args.shard ? ` [shard=${args.shard}]` : ''} for ${
      targets.length
    } municipalities (concurrency=${CONCURRENCY})`
  );

  const payload = await crawlTargets(
    targets.map((m) => m.id),
    keywords,
    { shard: args.shard, concurrency: CONCURRENCY, runLimitMs: RUN_LIMIT_MS }
  );

  for (const st of payload.sources) {
    const icon = { ok: 'OK ', partial: 'PRT' }[st.status] || 'ERR';
    console.log(
      `  [${icon}] [${st.region}] ${st.name.padEnd(10)} | total=${String(st.count).padStart(
        3
      )} | match=${String(st.matchedCount).padStart(2)} | ${st.durationMs}ms ${
        st.error ? `| ${st.error.slice(0, 200)}` : ''
      }`
    );
  }

  const outFile = path.resolve(ROOT_DIR, args.out || `shards/${args.shard || 'all'}.json`);
  await writeShard(outFile, payload);
  const okCount = payload.sources.filter((s) => s.status === 'ok').length;
  console.log(
    `[gongomonitor] Shard "${args.shard || 'all'}" done in ${Date.now() - startedAt}ms: ${okCount}/${targets.length} OK, ${payload.notices.length} raw notices -> ${outFile}`
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error('[gongomonitor] Fatal error:', err);
    process.exit(1);
  });
}
