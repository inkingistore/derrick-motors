import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

export type PrincipalType = 'owner' | 'employee';

export interface StatelessSession {
  isAdmin: boolean;
  exp: number;
  employeeId?: number;
  employeeRole?: string;
  authVersion?: number;
  principalType?: PrincipalType;
  principalId?: string;
  sid?: string;
  remember?: boolean;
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
    const employeeId = Number.isSafeInteger(parsed.employeeId) ? parsed.employeeId : undefined;
    const principalType = parsed.principalType === 'owner' || parsed.principalType === 'employee'
      ? parsed.principalType
      : (parsed.isAdmin ? 'owner' : (employeeId ? 'employee' : undefined));
    const principalId = typeof parsed.principalId === 'string' && parsed.principalId.trim()
      ? parsed.principalId
      : (principalType === 'owner' ? 'owner' : (employeeId ? String(employeeId) : undefined));
    return {
      isAdmin: !!parsed.isAdmin,
      exp: parsed.exp,
      employeeId,
      employeeRole: typeof parsed.employeeRole === 'string' ? parsed.employeeRole : undefined,
      authVersion: Number.isSafeInteger(parsed.authVersion) ? parsed.authVersion : undefined,
      principalType,
      principalId,
      sid: typeof parsed.sid === 'string' && parsed.sid.trim() ? parsed.sid : undefined,
    };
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
    (req as any).session = verified ? {
      isAdmin: verified.isAdmin,
      employeeId: verified.employeeId,
      employeeRole: verified.employeeRole,
      authVersion: verified.authVersion,
      principalType: verified.principalType,
      principalId: verified.principalId,
      sid: verified.sid,
    } : {};
    // Attach helper to allow refreshing/clearing
    (req as any).__setStatelessSession = (payload: Partial<StatelessSession>) => {
      const isAdmin = !!payload.isAdmin;
      const employeeId = Number.isSafeInteger(payload.employeeId) ? payload.employeeId : undefined;
      const principalType: PrincipalType | undefined = payload.principalType
        || (isAdmin ? 'owner' : (employeeId ? 'employee' : undefined));
      const principalId = typeof payload.principalId === 'string' && payload.principalId.trim()
        ? payload.principalId.trim()
        : (principalType === 'owner' ? 'owner' : (employeeId ? String(employeeId) : undefined));
      const remember = payload.remember !== false;
      const effectiveTtl = remember ? ttlMs : 12 * 60 * 60 * 1000;
      const sess: StatelessSession = {
        isAdmin,
        employeeId,
        employeeRole: payload.employeeRole,
        authVersion: payload.authVersion,
        principalType,
        principalId,
        sid: typeof payload.sid === 'string' && payload.sid.trim() ? payload.sid : undefined,
        exp: Date.now() + effectiveTtl,
      };
      const signed = sign(sess, secret);
      const secure = secureAuto ? req.secure || req.headers['x-forwarded-proto'] === 'https' : false;
      res.cookie(cookieName, signed, {
        httpOnly,
        sameSite,
        secure,
        ...(remember ? { maxAge: effectiveTtl } : {}),
        path: '/',
      });
      (req as any).session = {
        isAdmin: sess.isAdmin,
        employeeId: sess.employeeId,
        employeeRole: sess.employeeRole,
        authVersion: sess.authVersion,
        principalType: sess.principalType,
        principalId: sess.principalId,
        sid: sess.sid,
      };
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
    // Rolling refresh if authenticated
    if (verified && (verified.isAdmin || verified.employeeId)) {
      try {
        (req as any).__setStatelessSession({
          isAdmin: verified.isAdmin,
          employeeId: verified.employeeId,
          employeeRole: verified.employeeRole,
          authVersion: verified.authVersion,
          principalType: verified.principalType,
          principalId: verified.principalId,
          sid: verified.sid,
          remember: Date.now() + 12 * 60 * 60 * 1000 < verified.exp,
        });
      } catch {
        // ignore
      }
    }
    next();
  };
}