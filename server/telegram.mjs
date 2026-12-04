import { createPublicKey, verify } from 'node:crypto';

export const telegramOrigin = 'https://oauth.telegram.org';

export async function telegramUser(token, client, fetchJson) {
  const rejected = () => Object.assign(Error('Telegram не подтвердил личность'), { status: 502 });
  try {
    if (typeof token !== 'string' || token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw rejected();
    const [header, payload, signature] = token.split('.');
    const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url'));
    if (alg !== 'RS256' || typeof kid !== 'string' || !kid) throw rejected();

    const { keys } = await fetchJson(telegramOrigin + '/.well-known/jwks.json', { redirect: 'error' });
    const jwk = keys.find(key => key.kid === kid && key.kty === 'RSA' &&
      (!key.alg || key.alg === alg) && (!key.use || key.use === 'sig'));
    if (!jwk || !verify('RSA-SHA256', Buffer.from(header + '.' + payload),
      createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw rejected();

    const user = JSON.parse(Buffer.from(payload, 'base64url'));
    const now = Math.floor(Date.now() / 1000);
    if (user.iss !== telegramOrigin || user.aud !== client ||
      !Number.isSafeInteger(user.exp) || user.exp <= now ||
      !Number.isSafeInteger(user.iat) || user.iat > now + 60 ||
      typeof user.sub !== 'string' || !user.sub || user.sub.length > 255) throw rejected();
    return user;
  } catch {
    throw rejected();
  }
}
