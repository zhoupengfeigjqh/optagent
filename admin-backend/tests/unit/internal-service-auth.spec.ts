import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  INTERNAL_SERVICE_AUDIENCE,
  INTERNAL_SERVICE_ISSUER,
  INTERNAL_SERVICE_SUBJECT,
  verifyServiceToken,
} from '../../src/domain/auth/internal-service-auth.js';

const SECRET = 'test-secret-0123456789';

async function sign(secret: string, claims: Record<string, unknown> = {}, expSeconds = 60): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ jti: 'jti-1', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(INTERNAL_SERVICE_ISSUER)
    .setAudience(INTERNAL_SERVICE_AUDIENCE)
    .setSubject(INTERNAL_SERVICE_SUBJECT)
    .setIssuedAt(now)
    .setExpirationTime(now + expSeconds)
    .sign(new TextEncoder().encode(secret));
}

describe('verifyServiceToken', () => {
  it('合法 token 通过', async () => {
    const token = await sign(SECRET);
    await expect(verifyServiceToken(token, SECRET)).resolves.toBe(true);
  });

  it('签名/密钥不符失败', async () => {
    const token = await sign(SECRET);
    await expect(verifyServiceToken(token, 'wrong-secret-0123456')).resolves.toBe(false);
  });

  it('iss/aud/sub 不符失败', async () => {
    const bad = new SignJWT({ jti: 'x' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('other-issuer')
      .setAudience(INTERNAL_SERVICE_AUDIENCE)
      .setSubject(INTERNAL_SERVICE_SUBJECT)
      .setIssuedAt(Math.floor(Date.now() / 1000))
      .setExpirationTime(Math.floor(Date.now() / 1000) + 60)
      .sign(new TextEncoder().encode(SECRET));
    await expect(verifyServiceToken(bad, SECRET)).resolves.toBe(false);
  });

  it('过期失败', async () => {
    const token = await sign(SECRET, {}, -10);
    await expect(verifyServiceToken(token, SECRET)).resolves.toBe(false);
  });
});
