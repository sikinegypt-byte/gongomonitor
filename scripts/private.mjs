import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { foldText } from './parsers.mjs';

// 작업 사이에 넘기는 수집 파일의 앞머리. 파일은 AES-256-GCM 으로 암호화한다.
const MAGIC = Buffer.from('GMSHARD1');

function secretText() {
  const secret = String(process.env.GOSI_INGEST_SECRET || '').trim();
  const words = String(process.env.ARCHIVE_KEYWORDS || '').trim();
  if (secret) return `${secret}\n${words}`;
  if (process.env.GITHUB_ACTIONS) {
    throw new Error('GOSI_INGEST_SECRET 이 없어 수집 파일을 잠글 수 없음');
  }
  return '';
}

const keyOf = (text, salt) => crypto.scryptSync(text, salt, 32);

export function seal(text, secret) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyOf(secret, salt), iv);
  const body = Buffer.concat([c.update(text, 'utf-8'), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

export function unseal(buf, secret) {
  if (!buf.subarray(0, 8).equals(MAGIC)) throw new Error('잠긴 수집 파일이 아님');
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(secret, buf.subarray(8, 24)), buf.subarray(24, 36));
  d.setAuthTag(buf.subarray(36, 52));
  return Buffer.concat([d.update(buf.subarray(52)), d.final()]).toString('utf-8');
}

/** 수집 파일을 암호화해 적는다. 내 컴퓨터에서 비밀값 없이 돌리면 그대로 적는다. */
export async function writeShard(file, payload) {
  const secret = secretText();
  const text = JSON.stringify(payload);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, secret ? seal(text, secret) : text);
}

export async function readShard(file) {
  const buf = await fs.readFile(file);
  const secret = secretText();
  return JSON.parse(secret ? unseal(buf, secret) : buf.toString('utf-8'));
}

function decodings(value) {
  const plain = value.replace(/\+/g, ' ');
  const out = [plain];
  try {
    out.push(decodeURIComponent(plain));
  } catch {
    // UTF-8 이 아닌 주소
  }
  const bytes = plain.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  out.push(new TextDecoder('euc-kr').decode(Buffer.from(bytes, 'latin1')));
  return out;
}

/** 공고 주소에서 검색 칸의 값을 비우고 나머지는 그대로 둔다. */
export function hideSearchWords(url, keywords) {
  const words = new Set(keywords.map(foldText));
  return String(url || '').replace(/([?&;][^=&;#]*=)([^&;#]+)/g, (all, name, value) =>
    decodings(value).some((v) => words.has(foldText(v))) ? name : all
  );
}

/** 실행 기록에 찍는 글에서 검색어 자리를 ***로 바꾼다. */
export function maskWords(text, keywords) {
  return String(text || '')
    .replace(/https?:\/\/[^\s|)]+/g, (u) => hideSearchWords(u, keywords))
    .split(/(\s+)/)
    .map((w) => (keywords.some((k) => foldText(w).includes(foldText(k))) ? '***' : w))
    .join('');
}
