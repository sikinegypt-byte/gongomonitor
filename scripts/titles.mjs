import { fetchPage } from './http.mjs';
import { foldText, stripTags } from './parsers.mjs';

const CUT = /\s*(?:\.{2,}|…)$/;

export const isCut = (title = '') => CUT.test(title.trim());

/** 상세 화면에서, 목록에서 잘린 제목으로 시작하는 온전한 제목을 찾는다. 없으면 빈칸. */
export function fullTitle(html, cut) {
  const start = foldText(cut.trim().replace(CUT, ''));
  if (start.length < 6) return '';
  const body = html.replace(/<head\b[\s\S]*?<\/head>|<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, ' ');
  for (const part of body.split(/<\/?(?:t[dhr]|table|div|p|li|ul|dl|dt|dd|h[1-6]|br|a|strong|span|section|label|button)\b[^>]*>/i)) {
    const text = stripTags(part).replace(/\s+/g, ' ').trim();
    if (text.length <= 250 && !isCut(text) && foldText(text).startsWith(start)) return text;
  }
  return '';
}

/**
 * 잘린 제목을 상세 화면의 제목으로 바꾼다. 정해 둔 시간 안에서 새 공고부터 하고,
 * 남은 것은 다음 수집에서 이어 한다. 한 서버에는 한 번에 둘까지만 묻고, 세 번 이어서 안 열리면 그만둔다.
 */
export async function fillTitles(notices, { limitMs = 180_000, perHost = 60, workers = 60, read = fetchPage } = {}) {
  const until = Date.now() + limitMs;
  const hosts = new Map();
  for (const n of notices) {
    if (!isCut(n.title) || !/^https?:/.test(n.url || '')) continue;
    const host = new URL(n.url).host;
    const list = hosts.get(host) || [];
    hosts.set(host, list);
    if (list.length < perHost) list.push(n);
  }
  const lanes = [];
  for (const list of hosts.values()) {
    const state = { list, fails: 0 };
    lanes.push(state, state);
  }
  let filled = 0;
  const work = async () => {
    while (lanes.length > 0) {
      const lane = lanes.shift();
      while (lane.list.length > 0 && lane.fails < 3 && Date.now() < until) {
        const n = lane.list.shift();
        try {
          const page = await read(n.url, { timeoutMs: 8000 });
          lane.fails = 0;
          const title = fullTitle(page.html || '', n.title);
          if (title) {
            n.title = title;
            filled++;
          }
        } catch {
          lane.fails++;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, work));
  return filled;
}
