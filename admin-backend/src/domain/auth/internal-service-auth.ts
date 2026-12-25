import { jwtVerify } from 'jose';

export const INTERNAL_SERVICE_ISSUER = 'optagent-agent-backend';
export const INTERNAL_SERVICE_AUDIENCE = 'optagent-admin-internal';
export const INTERNAL_SERVICE_SUBJECT = 'agent-backend';

function keyOf(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** 校验 agent-backend 签发的服务 JWT；签名/iss/aud/sub/exp 任一不符即返回 false */
export async function verifyServiceToken(token: string, secret: string): Promise<boolean> {
  try {
    await jwtVerify(token, keyOf(secret), {
      issuer: INTERNAL_SERVICE_ISSUER,
      audience: INTERNAL_SERVICE_AUDIENCE,
      subject: INTERNAL_SERVICE_SUBJECT,
    });
    return true;
  } catch {
    return false;
  }
}
