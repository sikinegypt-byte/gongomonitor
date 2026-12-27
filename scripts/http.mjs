import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import dns from 'node:dns';
import { MUNICIPALITIES } from './municipalities.mjs';

const customDnsResolver = new dns.Resolver();
try {
  dns.setDefaultResultOrder('ipv4first');
  customDnsResolver.setServers(['8.8.8.8', '1.1.1.1', '168.126.63.1']);
} catch {
}

function resilientLookup(hostname, options, callback) {
  const cb = typeof options === 'function' ? options : callback;
  const opts = typeof options === 'object' && options ? { ...options, family: 4 } : { family: 4 };
  dns.lookup(hostname, opts, (err, address, family) => {
    if (!err && address) {
      return cb(null, address, family);
    }
    customDnsResolver.resolve4(hostname, (rErr, addresses) => {
      if (!rErr && addresses && addresses.length > 0) {
        if (opts.all) {
          return cb(null, addresses.map((a) => ({ address: a, family: 4 })));
        }
        return cb(null, addresses[0], 4);
      }
      cb(err || rErr);
    });
  });
}

const httpsAgent = new https.Agent({
  keepAlive: false,
  lookup: resilientLookup,
});

const OLD_CIPHERS = {
  keepAlive: false,
  minVersion: 'TLSv1',
  ciphers: 'DEFAULT:@SECLEVEL=0',
  lookup: resilientLookup,
  secureOptions:
    (crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT || 0) |
    (crypto.constants.SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION || 0),
};

/** 암호 방식이 오래된 지자체 누리집용. 인증서는 확인한다. */
const oldCipherAgent = new https.Agent(OLD_CIPHERS);

/** 인증서가 잘못 설치되었거나 만료된 지자체 누리집용. 공개된 공고 목록을 읽을 때만 쓴다. */
const badCertAgent = new https.Agent({ ...OLD_CIPHERS, rejectUnauthorized: false });

/** 'www.aa.go.kr' → 'aa.go.kr', 'aa.eminwon.seoul.kr' → 'eminwon.seoul.kr' */
const siteOf = (host) => host.toLowerCase().split('.').slice(-3).join('.');

const MUNI_SITES = new Set(
  MUNICIPALITIES.flatMap((m) => [m.homepage, ...m.sources.map((s) => s.url || (s.host ? `https://${s.host}` : ''))])
    .filter((u) => /^https?:/.test(u || ''))
    .map((u) => siteOf(new URL(u).hostname))
);

/** 수집 대상으로 적어 둔 지자체 누리집인지 */
export const isMuniHost = (host) => MUNI_SITES.has(siteOf(host));

const CERT_ERROR =
  /^(ERR_TLS_CERT_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|INVALID_CA|INVALID_PURPOSE)/;
const CIPHER_ERROR = /^(EPROTO|ERR_SSL_)/;

/** 기본 방식으로 연결되지 않은 곳과 그곳에 쓰는 방식 */
const hostAgents = new Map();

/** 기본 방식 → 오래된 암호 방식 → 인증서 예외 순서로, 앞의 것이 안 될 때만 다음으로 넘어간다. */
async function sendHttps(send, host, allowOldTls) {
  if (hostAgents.has(host)) return send(hostAgents.get(host));
  let agent = httpsAgent;
  for (;;) {
    try {
      const res = await send(agent);
      if (agent !== httpsAgent) hostAgents.set(host, agent);
      return res;
    } catch (err) {
      const code = String(err.code || '');
      const badCert = CERT_ERROR.test(code);
      const oldCipher = CIPHER_ERROR.test(code) || (err.beforeTls && code === 'ECONNRESET');
      if (!allowOldTls(host)) throw err;
      if (badCert && agent !== badCertAgent) agent = badCertAgent;
      else if (oldCipher && agent === httpsAgent) agent = oldCipherAgent;
      else throw err;
      console.warn(`[${agent === badCertAgent ? '인증서 예외' : '오래된 암호 방식'}] ${host} (${code})`);
    }
  }
}

const httpAgent = new http.Agent({
  keepAlive: false,
  lookup: resilientLookup,
});

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept-Encoding': 'gzip, deflate, br',
  Connection: 'close',
};

// 게시판 한 쪽이 이보다 크면 잘못된 응답으로 보고 받지 않는다.
const MAX_PAGE_BYTES = 20 * 1024 * 1024;

function decompressBuffer(buffer, encoding) {
  const limit = { maxOutputLength: MAX_PAGE_BYTES };
  const enc = (encoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buffer, limit);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buffer, limit);
    if (enc.includes('deflate')) {
      try {
        return zlib.inflateSync(buffer, limit);
      } catch {
        return zlib.inflateRawSync(buffer, limit);
      }
    }
  } catch {
    return buffer;
  }
  return buffer;
}

let eucKrEncodeMap = null;

function getEucKrEncodeMap() {
  if (eucKrEncodeMap) return eucKrEncodeMap;
  eucKrEncodeMap = new Map();
  const decoder = new TextDecoder('euc-kr', { fatal: true });
  const pair = new Uint8Array(2);
  for (let b1 = 0x81; b1 <= 0xfe; b1++) {
    pair[0] = b1;
    for (let b2 = 0x41; b2 <= 0xfe; b2++) {
      if ((b2 > 0x5a && b2 < 0x61) || (b2 > 0x7a && b2 < 0x81) || b2 === 0xff) continue;
      pair[1] = b2;
      try {
        const ch = decoder.decode(pair);
        if (ch.length === 1 && !eucKrEncodeMap.has(ch)) {
          eucKrEncodeMap.set(ch, [b1, b2]);
        }
      } catch {
      }
    }
  }
  return eucKrEncodeMap;
}

export function encodeEucKrPercent(str = '') {
  const map = getEucKrEncodeMap();
  let out = '';
  for (const ch of String(str)) {
    const code = ch.charCodeAt(0);
    if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      ch === '-' ||
      ch === '_' ||
      ch === '.' ||
      ch === '*'
    ) {
      out += ch;
    } else if (ch === ' ') {
      out += '+';
    } else if (code < 0x80) {
      out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      const bytes = map.get(ch);
      if (bytes) {
        out += `%${bytes[0].toString(16).toUpperCase().padStart(2, '0')}%${bytes[1]
          .toString(16)
          .toUpperCase()
          .padStart(2, '0')}`;
      } else {
        out += encodeURIComponent(ch);
      }
    }
  }
  return out;
}

function scoreKoreanText(text) {
  const bad = (text.match(/\uFFFD/g) || []).length;
  const hangul = (text.match(/[가-힣]/g) || []).length;
  const compatHanja = (text.match(/[\uF900-\uFAFF]/g) || []).length;
  const hanja = (text.match(/[\u4E00-\u9FFF]/g) || []).length;
  return hangul * 3 - bad * 30 - compatHanja * 15 - hanja * 2;
}

export function detectKoreanCharset(buffer, contentType = '') {
  const ct = contentType.toLowerCase();
  const asciiHead = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('latin1');
  const metaMatch = asciiHead.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i);
  const declared = (metaMatch?.[1] || '').toLowerCase();

  const wantsEucKr =
    ct.includes('euc-kr') ||
    ct.includes('ks_c_5601') ||
    ct.includes('cp949') ||
    declared.includes('euc-kr') ||
    declared.includes('ks_c_5601') ||
    declared.includes('cp949');

  const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  let eucText = '';
  try {
    eucText = new TextDecoder('euc-kr', { fatal: false }).decode(buffer);
  } catch {
    return 'utf-8';
  }

  const utf8Bad = (utf8Text.match(/\uFFFD/g) || []).length;
  const eucBad = (eucText.match(/\uFFFD/g) || []).length;
  const utf8Hangul = (utf8Text.match(/[가-힣]/g) || []).length;
  const eucHangul = (eucText.match(/[가-힣]/g) || []).length;

  if (utf8Hangul === 0 && eucHangul === 0 && utf8Bad === 0 && eucBad === 0) {
    return wantsEucKr ? 'euc-kr' : 'utf-8';
  }

  const utf8Score = scoreKoreanText(utf8Text);
  const eucScore = scoreKoreanText(eucText);

  if (wantsEucKr) {
    if (utf8Bad === 0 && utf8Hangul > 0 && utf8Score > eucScore) {
      return 'utf-8';
    }
    return 'euc-kr';
  }

  if (eucScore > utf8Score && (utf8Bad > 0 || eucHangul > utf8Hangul)) {
    return 'euc-kr';
  }
  return 'utf-8';
}

export function decodeKoreanHtml(buffer, contentType = '') {
  const charset = detectKoreanCharset(buffer, contentType);
  return new TextDecoder(charset, { fatal: false }).decode(buffer);
}

function extractClientRedirect(html = '') {
  if (!html || html.length > 15000) return '';
  const meta = html.match(
    /<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*url\s*=\s*([^"';\s>]+)/i
  );
  if (meta?.[1]) return meta[1].replace(/&amp;/g, '&').trim();

  const js = html.match(
    /(?:window\.|top\.|self\.|document\.)?location(?:\.href)?\s*=\s*["']([^"'\s]+)["']|(?:window\.|top\.|self\.)?location\.replace\s*\(\s*["']([^"'\s]+)["']\s*\)/i
  );
  const target = js?.[1] || js?.[2] || '';
  if (target && !/^javascript:/i.test(target) && target !== '#' && target.length < 300) {
    return target.replace(/&amp;/g, '&').trim();
  }
  return '';
}

export async function fetchPage(url, options = {}) {
  const {
    method = 'GET',
    body = null,
    headers = {},
    timeoutMs = 25000,
    connectTimeoutMs = 9000,
    maxRedirects = 6,
    cookies = new Map(),
    followClientRedirects = false,
    allowOldTls = isMuniHost,
  } = options;

  let currentUrl = url;
  let currentMethod = method.toUpperCase();
  let currentBody = body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = new URL(currentUrl);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;

    const reqHeaders = {
      ...DEFAULT_HEADERS,
      ...headers,
    };

    if (cookies.size > 0) {
      reqHeaders.Cookie = [...cookies.entries()]
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    if (currentBody != null) {
      const buf = Buffer.isBuffer(currentBody)
        ? currentBody
        : Buffer.from(String(currentBody), 'utf-8');
      if (!reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      }
      reqHeaders['Content-Length'] = String(buf.length);
      currentBody = buf;
    }

    const send = (agent) => new Promise((resolve, reject) => {
      let secured = false;
      const req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: currentMethod,
          headers: reqHeaders,
          agent,
          timeout: timeoutMs,
        },
        (res) => {
          const setCookies = res.headers['set-cookie'] || [];
          for (const sc of setCookies) {
            const pair = sc.split(';')[0];
            const eq = pair.indexOf('=');
            if (eq > 0) {
              cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
            }
          }

          const chunks = [];
          res.on('error', reject);
          res.on('aborted', () => reject(new Error('response aborted')));
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_PAGE_BYTES) req.destroy(new Error('응답이 너무 큼'));
            else chunks.push(chunk);
          });
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode || 0,
              headers: res.headers,
              buffer: Buffer.concat(chunks),
            });
          });
        }
      );

      const connectTimer = setTimeout(() => {
        req.destroy(new Error(`Connect timeout after ${connectTimeoutMs}ms`));
      }, connectTimeoutMs);
      const connected = () => clearTimeout(connectTimer);
      req.on('socket', (socket) => {
        if (socket.connecting) socket.once('connect', connected);
        else connected();
        socket.once('secureConnect', () => {
          secured = true;
        });
      });
      req.on('close', connected);

      req.on('timeout', () => {
        req.destroy(new Error(`Timeout after ${timeoutMs}ms`));
      });
      req.on('error', (err) => {
        err.beforeTls = isHttps && !secured;
        reject(err);
      });

      if (currentBody != null) {
        req.write(currentBody);
      }
      req.end();
    });

    const resData = isHttps ? await sendHttps(send, parsed.hostname, allowOldTls) : await send(httpAgent);

    if (
      [301, 302, 303, 307, 308].includes(resData.statusCode) &&
      resData.headers.location
    ) {
      let loc = String(resData.headers.location).trim();

      loc = loc.replace(/^(https?:\/\/[a-z0-9.-]+\.(?:go\.kr|kr|net|org))(emwp\/)/i, '$1/$2');
      currentUrl = new URL(loc, currentUrl).toString();
      if (resData.statusCode === 303 || resData.statusCode === 302 || resData.statusCode === 301) {
        currentMethod = 'GET';
        currentBody = null;
      }
      continue;
    }

    const rawBuf = decompressBuffer(resData.buffer, resData.headers['content-encoding']);
    const charset = detectKoreanCharset(rawBuf, resData.headers['content-type'] || '');
    const html = new TextDecoder(charset, { fatal: false }).decode(rawBuf);

    if (
      followClientRedirects &&
      resData.statusCode >= 200 &&
      resData.statusCode < 300 &&
      hop < maxRedirects
    ) {
      const nextRel = extractClientRedirect(html);
      if (nextRel) {
        try {
          const nextAbs = new URL(nextRel, currentUrl).toString();
          if (nextAbs !== currentUrl) {
            currentUrl = nextAbs;
            currentMethod = 'GET';
            currentBody = null;
            continue;
          }
        } catch {
        }
      }
    }

    return {
      ok: resData.statusCode >= 200 && resData.statusCode < 300,
      statusCode: resData.statusCode,
      url: currentUrl,
      headers: resData.headers,
      charset,
      html,
    };
  }

  throw new Error(`Too many redirects for ${url}`);
}
