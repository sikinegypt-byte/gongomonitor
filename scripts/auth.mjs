/** 토큰을 받는 곳(aud)이 정해 둔 주소이거나 그 아래 경로인지 */
export function isAudience(aud, expected) {
  const base = String(expected || '').replace(/\/+$/, '');
  const got = String(aud || '');
  return base !== '' && (got === base || got.startsWith(`${base}/`));
}
