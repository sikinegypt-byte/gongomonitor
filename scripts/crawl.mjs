import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MUNICIPALITIES, DEFAULT_KEYWORDS } from './municipalities.mjs';
import { fetchPage, encodeEucKrPercent } from './http.mjs';
import { hideSearchWords, maskWords, readShard, writeShard } from './private.mjs';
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
  normalizeDate,
} from './parsers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_DATA_FILE = path.join(ROOT_DIR, 'data', 'notices.json');

const DAEJEON_HUB_URL =
  'https://www.daejeon.go.kr/drh/MediaList.do?notiType=NOTI_06&menuSeq=2564';

export const RETENTION_DAYS_GENERAL = 30;
export const MAX_GENERAL_PER_MUNI = 60;
export const RETENTION_DAYS_MATCHED = 1095;
const CONCURRENCY = 12;
const LIST_FALLBACK_PAGES = 5;

const MUNI_LIMIT_MS = 120 * 1000;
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

function makeNoticeId(muniId, item) {
  const keyBase = item.noticeNo
    ? `${muniId}:${item.noticeNo}`
    : `${muniId}:${item.date}:${item.title}`;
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
  const actionUrl = `${protocol}://${host}/emwp/gov/mogaha/ntis/web/ofr/action/OfrAction.do`;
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
  for (const at of attempts) {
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

async function fetchSaeolSource(src, keywords) {
  const errors = [];
  for (const protocol of [src.protocol || 'https', ...(src.fallbackProtocols || [])]) {
    const ctx = { protocol, host: src.host, cookies: new Map() };
    try {
      const list = await listSaeol(ctx, src, errors);
      if (!list) continue;
      const endpoint = `${protocol}://${src.host}`;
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

async function openBoard(url, mode, cookies, keywords) {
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
          keywords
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
    queries.push((word) =>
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

async function readBoard(url, { mode = 'generic', searchParam = '', keywords }) {
  const cookies = new Map();
  const board = await openBoard(url, mode, cookies, keywords);
  if (board.kind === 'done') return board.result;
  const endpoint = board.url;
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
  return { items: [...board.items, ...extra], endpoint, search };
}

async function fetchGenericSource(src, keywords) {
  return readBoard(src.url, {
    mode: src.type === 'chungnam-sap' ? 'chungnam-sap' : 'generic',
    searchParam: src.searchParam,
    keywords,
  });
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
    if (/입찰|채용|시험|계약|공지사항|분묘|유관기관|타기관|입법예고|질의|행정처분|아파트|특별공급/.test(text)) continue;
    let abs;
    try {
      abs = new URL(href, baseUrl).toString();
    } catch {
      continue;
    }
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

async function fetchHomepageDiscoverSource(src, keywords) {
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
      const got = await readBoard(cand, { keywords });
      if (gradeOf(got) === 'ok') return got;
      if (!best || (gradeOf(got) === 'partial' && gradeOf(best) === 'stale')) best = got;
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

async function fetchDamyangSource(src, keywords) {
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
  const search = await searchAll(ask, keywords, items);
  return { items: [...items, ...search.items], endpoint: src.url, search };
}

const SOURCE_READERS = {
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

export async function crawlMunicipality(muni, keywords) {
  const startedAt = Date.now();
  const collected = [];
  const errors = [];
  let grade = 'error';
  let endpoint = '';
  let note = '';
  const rank = { error: 0, stale: 1, partial: 2, ok: 3 };
  const isBoard = (s) => s.type === 'generic-table' || s.type === 'chungnam-sap';

  for (let i = 0; i < muni.sources.length; i++) {
    const src = muni.sources[i];
    if (grade === 'ok' && !src.alwaysSupplement) {

      if (!(isBoard(src) && isBoard(muni.sources[i - 1]))) continue;
    }
    if (Date.now() - startedAt > MUNI_LIMIT_MS) break;
    try {
      const got = await withLimit(
        (SOURCE_READERS[src.type] || fetchGenericSource)(src, keywords),
        startedAt + MUNI_LIMIT_MS - Date.now()
      );
      collected.push(...got.items);
      const g = gradeOf(got);
      if (rank[g] > rank[grade]) {
        grade = g;
        endpoint = got.endpoint;
        note =
          g === 'stale'
            ? `게시판이 ${newestDate(got.items) || '날짜 없음'}에서 멈춰 있음`
            : g === 'partial'
              ? `낱말 검색은 확인 못 함 | ${got.search?.reason || ''}`
              : '';
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  const durationMs = Date.now() - startedAt;

  const seen = new Map();
  const nowIso = new Date().toISOString();
  for (const raw of collected) {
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
        date: raw.date || nowIso.slice(0, 10),
        url: hideSearchWords(raw.url || muni.homepage, keywords),
        matchedKeywords,
        ...(raw.viaKeywords ? { viaKeywords: raw.viaKeywords } : {}),
        firstSeenAt: nowIso,
      });
    }
  }

  const notices = [...seen.values()];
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

async function listUnread(dir) {
  const read = new Set();
  const names = await fs.readdir(dir, { recursive: true });
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const { sources } = await readShard(path.join(dir, name));
    for (const s of sources) if (s.status === 'ok') read.add(s.id);
  }
  return MUNICIPALITIES.map((m) => m.id).filter((id) => !read.has(id));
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
    throw new Error(`No municipalities matched shard "${args.shard}"`);
  }

  console.log(
    `[gosi-monitor] Starting crawl${args.shard ? ` [shard=${args.shard}]` : ''} for ${
      targets.length
    } municipalities (concurrency=${CONCURRENCY})`
  );

  const runLimit = startedAt + RUN_LIMIT_MS;
  const results = [];
  await runPool(targets, CONCURRENCY, async (muni) => {

    if (Date.now() < runLimit) results.push(await crawlMunicipality(muni, keywords));
  });

  for (const r of results) {
    const st = r.sourceStatus;
    const icon = { ok: 'OK ', partial: 'PRT' }[st.status] || 'ERR';
    console.log(
      `  [${icon}] [${st.region}] ${st.name.padEnd(10)} | total=${String(st.count).padStart(
        3
      )} | match=${String(st.matchedCount).padStart(2)} | ${st.durationMs}ms ${
        st.error ? `| ${st.error.slice(0, 200)}` : ''
      }`
    );
  }

  if (args.shard || args.out) {
    const outFile = path.resolve(ROOT_DIR, args.out || `shards/shard-${args.shard}.json`);
    const shardPayload = {
      shard: args.shard || 'all',
      updatedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      sources: results.map((r) => r.sourceStatus),
      notices: results.flatMap((r) => r.notices),
    };
    await writeShard(outFile, shardPayload);
    const okCount = shardPayload.sources.filter((s) => s.status === 'ok').length;
    console.log(
      `[gosi-monitor] Shard "${shardPayload.shard}" done in ${shardPayload.elapsedMs}ms: ${okCount}/${targets.length} OK, ${shardPayload.notices.length} raw notices -> ${outFile}`
    );
    return;
  }

  let existing = null;
  try {
    existing = JSON.parse(await fs.readFile(DEFAULT_DATA_FILE, 'utf-8'));
  } catch {
    existing = null;
  }

  const merged = new Map();
  for (const n of existing?.notices || []) {
    merged.set(n.id, n);
  }
  for (const r of results) {
    for (const notice of r.notices) {
      const prev = merged.get(notice.id);
      merged.set(
        notice.id,
        prev ? { ...notice, firstSeenAt: prev.firstSeenAt || notice.firstSeenAt } : notice
      );
    }
  }

  const finalNotices = pruneAndSortNotices(merged, keywords);
  const retainedMatchByMuni = new Map();
  for (const n of finalNotices) {
    if (n.matchedKeywords.length > 0) {
      retainedMatchByMuni.set(
        n.municipalityId,
        (retainedMatchByMuni.get(n.municipalityId) || 0) + 1
      );
    }
  }

  const sources = results.map((r) => ({
    ...r.sourceStatus,
    matchedCount: retainedMatchByMuni.get(r.sourceStatus.id) || 0,
  }));
  const okCount = sources.filter((s) => s.status === 'ok').length;
  const matchedTotal = finalNotices.filter((n) => n.matchedKeywords.length > 0).length;
  const todayKst = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
  const todayMatched = finalNotices.filter(
    (n) => n.matchedKeywords.length > 0 && n.date === todayKst
  ).length;

  const payload = {
    updatedAt: new Date().toISOString(),
    updatedAtKst: new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date()),
    keywords,
    summary: {
      totalMunicipalities: sources.length,
      basicMunicipalities: sources.filter((s) => s.tier === 'basic').length,
      okMunicipalities: okCount,
      errorMunicipalities: sources.length - okCount,
      totalNotices: finalNotices.length,
      matchedNotices: matchedTotal,
      todayMatched,
      elapsedMs: Date.now() - startedAt,
    },
    sources,
    notices: finalNotices,
  };

  await fs.mkdir(path.dirname(DEFAULT_DATA_FILE), { recursive: true });
  await fs.writeFile(DEFAULT_DATA_FILE, JSON.stringify(payload), 'utf-8');

  console.log(
    `[gosi-monitor] Done in ${payload.summary.elapsedMs}ms: ${okCount}/${sources.length} sources OK, ${finalNotices.length} notices (${matchedTotal} matched).`
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error('[gosi-monitor] Fatal error:', err);
    process.exit(1);
  });
}
