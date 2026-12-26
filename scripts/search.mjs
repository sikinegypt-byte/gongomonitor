import { decodeHtmlEntities, matchKeywords, stripTags } from './parsers.mjs';

export const FRESH_DAYS = 45;
export const CONTROL_WORD = '공고';

export function newestDate(items) {
  return items.reduce((max, it) => (it.date && it.date > max ? it.date : max), '');
}

export function isFreshList(items, nowMs = Date.now()) {
  const newest = Date.parse(newestDate(items));
  return Number.isFinite(newest) && nowMs - newest <= FRESH_DAYS * 86400 * 1000;
}

export function isTruncatedTitle(title = '') {
  return /(\.{2,}|…)\s*$/.test(title);
}

const rowKey = (it) => `${it.date}|${it.noticeNo}|${it.title}`;

export function judgeSearch(rows, baseline, kw) {
  if (rows.length === 0) return { verdict: 'empty', items: [] };
  const baseKeys = new Set(baseline.map(rowKey));
  const head = rows.slice(0, 5);
  const has = (it) => matchKeywords(`${it.title} ${it.noticeNo}`, [kw]).length > 0;
  const hits = rows.filter(has);
  const sameAsList = head.every((it) => baseKeys.has(rowKey(it)));
  const cut = rows.filter((it) => !has(it) && isTruncatedTitle(it.title));

  if (sameAsList && hits.length < rows.length) return { verdict: 'ignored', items: hits };
  if (hits.length === 0 && cut.length < rows.length) {
    const overlap = rows.some((it) => baseKeys.has(rowKey(it)));
    return { verdict: overlap ? 'ignored' : 'empty', items: [] };
  }

  return {
    verdict: 'ok',
    items: [...hits, ...cut.map((it) => ({ ...it, viaKeywords: [kw] }))],
  };
}

export function keywordVariants(kw) {
  return [...new Set([kw, kw.toLowerCase(), kw.toUpperCase()])];
}

export async function searchAll(send, keywords, baseline) {
  const query = async (word) => {
    try {
      return await send(word);
    } catch (err) {
      if (!/socket|ECONNRESET|Connect timeout|aborted/i.test(err.message)) throw err;
      await new Promise((r) => setTimeout(r, 1000));
      return send(word);
    }
  };
  const found = [];
  let sawOk = false;
  let bad = '';
  const runOne = async (kw) => {
    for (const word of keywordVariants(kw)) {
      try {
        const { verdict, items } = judgeSearch(await query(word), baseline, kw);
        found.push(...items);
        if (verdict === 'ok') {
          sawOk = true;
          return;
        }
        if (verdict === 'ignored') {
          bad ||= '검색어가 적용되지 않음';
          return;
        }
      } catch (err) {
        bad ||= `검색 실패(${err.message})`;
        return;
      }
    }
  };
  const [first, ...rest] = keywords;
  await runOne(first);
  if (bad) return { ok: false, reason: bad, items: found };
  await Promise.all(rest.map(runOne));
  if (bad) return { ok: false, reason: bad, items: found };
  if (!sawOk) {
    try {
      const rows = await query(CONTROL_WORD);
      if (!rows.some((it) => `${it.title} ${it.noticeNo}`.includes(CONTROL_WORD))) {
        return { ok: false, reason: '검색이 늘 0건으로 나옴', items: found };
      }
    } catch (err) {
      return { ok: false, reason: `검색 실패(${err.message})`, items: found };
    }
  }
  return { ok: true, reason: '', items: found };
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

export function findSearchForm(html = '', pageUrl = '') {
  const page = new URL(pageUrl);
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  let best = null;
  for (const fm of clean.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const [, formAttrs, body] = fm;
    let action;
    try {
      const raw = (attr(formAttrs, 'action') || '').trim();
      action = new URL(!raw || raw === '#' || /^javascript:/i.test(raw) ? pageUrl : raw, pageUrl);
    } catch {
      continue;
    }
    if (action.host !== page.host) continue;
    const label = `${attr(formAttrs, 'name') || ''} ${attr(formAttrs, 'id') || ''}`;
    if (/research|login|total/i.test(label)) continue;

    const params = [];
    let field = '';
    let score = 0;
    for (const im of body.matchAll(/<input\b([^>]*)>/gi)) {
      const name = attr(im[1], 'name');
      if (!name) continue;
      const type = (attr(im[1], 'type') || 'text').toLowerCase();
      const value = attr(im[1], 'value') || '';
      if (type === 'text' || type === 'search') {
        const hint = `${name} ${attr(im[1], 'title') || ''} ${attr(im[1], 'placeholder') || ''}`;
        const isDate = /date|날짜|일자|시작일|종료일|bgn|sdt|edt/i.test(hint);
        if (!field && !isDate && /^sv\b|검색|search|srch|key|word|sval|krwd|title|sj|temp|txt|query|stx/i.test(hint)) {
          field = name;
        } else {
          params.push([name, value]);
        }
      } else if (type === 'hidden' || ((type === 'radio' || type === 'checkbox') && /\bchecked\b/i.test(im[1]))) {
        params.push([name, value]);
      }
    }
    if (!field) continue;

    for (const sm of body.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
      const name = attr(sm[1], 'name');
      if (!name) continue;
      const options = [...sm[2].matchAll(/<option\b([^>]*)>([^<]*)/gi)].map((o) => ({
        value: attr(o[1], 'value') ?? stripTags(o[2]),
        text: stripTags(o[2]).replace(/\s+/g, ''),
        selected: /\bselected\b/i.test(o[1]),
      }));
      const byTitle = options.find((o) => /^(글)?제목$|^공고명$|^건명$|^고시공고명$/.test(o.text)) ||
        options.find((o) => /제목/.test(o.text));
      const chosen = byTitle || options.find((o) => o.selected) || options[0];
      if (byTitle) score += 5;
      if (chosen) params.push([name, chosen.value]);
    }
    if (action.pathname === page.pathname) score += 3;
    if (/\/search\//i.test(action.pathname)) score -= 6;
    if (score > 0 && (!best || score > best.score)) {
      best = {
        score,
        field,
        params,
        action: action.toString(),
        method: (attr(formAttrs, 'method') || 'get').toUpperCase() === 'POST' ? 'POST' : 'GET',
      };
    }
  }
  return best;
}

function pageTwoLink(html) {
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]{0,200}?)<\/a>/gi)) {
    if (stripTags(m[2]) !== '2') continue;
    const href = attr(m[1], 'href') || '';
    const hit = href.match(/[?&]([^=&?]*(?:page|pg|cp)[^=&?]*)=2(?=&|$|#)/i);
    if (hit) return { href, param: hit[1] };
  }
  return null;
}

export function findPageParam(html = '') {
  return pageTwoLink(html)?.param || '';
}

export function findPager(html = '', pageUrl = '') {
  const link = pageTwoLink(html);
  if (!link) return null;
  return (n) => {
    const u = new URL(link.href, pageUrl);
    u.searchParams.set(link.param, String(n));
    return u.toString();
  };
}
