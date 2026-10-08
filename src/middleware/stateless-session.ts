import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

export interface StatelessSession {
  isAdmin: boolean;
  exp: number;
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(s: string): Buffer {
  let t = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = t.length % 4;
  if (pad === 2) t += '==';
  else if (pad === 3) t += '=';
  else if (pad !== 0) {
    // try to repair
    while (t.length % 4 !== 0) t += '=';
  }
  return Buffer.from(t, 'base64');
}

function sign(payload: StatelessSession, secret: string): string {
  const json = JSON.stringify(payload);
  const data = Buffer.from(json);
  const sig = crypto.createHmac('sha256', secret).update(data).digest();
  return base64UrlEncode(data) + '.' + base64UrlEncode(sig);
}

function verify(token: string | undefined, secret: string): StatelessSession | null {
  if (!token || token.indexOf('.') < 0) return null;
  const [enc, sigEnc] = token.split('.');
  try {
    const data = base64UrlDecode(enc);
    const sig = base64UrlDecode(sigEnc);
    const expected = crypto.createHmac('sha256', secret).update(data).digest();
    if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) {
      return null;
    }
    const parsed = JSON.parse(data.toString('utf8')) as StatelessSession;
    if (!parsed || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null;
    return { isAdmin: !!parsed.isAdmin, exp: parsed.exp };
  } catch {
    return null;
  }
}

export interface StatelessSessionOptions {
  cookieName: string;
  secret: string;
  ttlMs: number;
  secureAuto: boolean;
  sameSite: 'lax' | 'strict' | 'none';
  httpOnly: boolean;
}

export function createStatelessSession({
  cookieName,
  secret,
  ttlMs,
  secureAuto,
  sameSite,
  httpOnly,
}: StatelessSessionOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const token = (req.headers.cookie || '')
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(cookieName + '='))
      ?.substring(cookieName.length + 1);
    const verified = verify(token, secret);
    (req as any).session = verified ? { isAdmin: verified.isAdmin } : {};
    // Attach helper to allow refreshing/clearing
    (req as any).__setStatelessSession = (payload: Partial<StatelessSession>) => {
      const sess: StatelessSession = {
        isAdmin: !!payload.isAdmin,
        exp: Date.now() + ttlMs,
      };
      const signed = sign(sess, secret);
      const secure = secureAuto ? req.secure || req.headers['x-forwarded-proto'] === 'https' : false;
      res.cookie(cookieName, signed, {
        httpOnly,
        sameSite,
        secure,
        maxAge: ttlMs,
        path: '/',
      });
      (req as any).session = { isAdmin: sess.isAdmin };
    };
    (req as any).__clearStatelessSession = () => {
      const secure = secureAuto ? req.secure || req.headers['x-forwarded-proto'] === 'https' : false;
      res.clearCookie(cookieName, {
        httpOnly,
        sameSite,
        secure,
        path: '/',
      });
      (req as any).session = {};
    };
    // Rolling refresh if admin
    if (verified && verified.isAdmin) {
      try {
        (req as any).__setStatelessSession({ isAdmin: true });
      } catch {
        // ignore
      }
    }
    next();
  };
}