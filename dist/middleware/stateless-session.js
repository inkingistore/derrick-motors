"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createStatelessSession = createStatelessSession;
const crypto_1 = __importDefault(require("crypto"));
function base64UrlEncode(buf) {
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64UrlDecode(s) {
    let t = s.replace(/-/g, '+').replace(/_/g, '/');
    const pad = t.length % 4;
    if (pad === 2)
        t += '==';
    else if (pad === 3)
        t += '=';
    else if (pad !== 0) {
        // try to repair
        while (t.length % 4 !== 0)
            t += '=';
    }
    return Buffer.from(t, 'base64');
}
function sign(payload, secret) {
    const json = JSON.stringify(payload);
    const data = Buffer.from(json);
    const sig = crypto_1.default.createHmac('sha256', secret).update(data).digest();
    return base64UrlEncode(data) + '.' + base64UrlEncode(sig);
}
function verify(token, secret) {
    if (!token || token.indexOf('.') < 0)
        return null;
    const [enc, sigEnc] = token.split('.');
    try {
        const data = base64UrlDecode(enc);
        const sig = base64UrlDecode(sigEnc);
        const expected = crypto_1.default.createHmac('sha256', secret).update(data).digest();
        if (sig.length !== expected.length || !crypto_1.default.timingSafeEqual(sig, expected)) {
            return null;
        }
        const parsed = JSON.parse(data.toString('utf8'));
        if (!parsed || typeof parsed.exp !== 'number')
            return null;
        if (Date.now() > parsed.exp)
            return null;
        return { isAdmin: !!parsed.isAdmin, exp: parsed.exp };
    }
    catch {
        return null;
    }
}
function createStatelessSession({ cookieName, secret, ttlMs, secureAuto, sameSite, httpOnly, }) {
    return (req, res, next) => {
        const token = (req.headers.cookie || '')
            .split(';')
            .map((c) => c.trim())
            .find((c) => c.startsWith(cookieName + '='))
            ?.substring(cookieName.length + 1);
        const verified = verify(token, secret);
        req.session = verified ? { isAdmin: verified.isAdmin } : {};
        // Attach helper to allow refreshing/clearing
        req.__setStatelessSession = (payload) => {
            const sess = {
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
            req.session = { isAdmin: sess.isAdmin };
        };
        req.__clearStatelessSession = () => {
            const secure = secureAuto ? req.secure || req.headers['x-forwarded-proto'] === 'https' : false;
            res.clearCookie(cookieName, {
                httpOnly,
                sameSite,
                secure,
                path: '/',
            });
            req.session = {};
        };
        // Rolling refresh if admin
        if (verified && verified.isAdmin) {
            try {
                req.__setStatelessSession({ isAdmin: true });
            }
            catch {
                // ignore
            }
        }
        next();
    };
}
//# sourceMappingURL=stateless-session.js.map