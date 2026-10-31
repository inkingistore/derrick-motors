import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'http';
import { looksLikeCookieChallenge, solveCookieChallenge } from '../lib/bot-cookie';
import { scanCarUrl, resetCookieJar } from '../services/scraper';

/**
 * A first request to some marketplaces returns a tiny script whose only job is
 * to set a cookie and reload. It is larger than the "empty body" threshold, so
 * before this was handled the page was accepted as content and the scan
 * returned zero cars with no error.
 */

const CHALLENGE = `<script>
  var k = ["cookie", "gate", "|location.href=location.href|"];
  document[k[0]] = k[1] + "=abc123#;";
  setTimeout("location.href=location.href", 10);
</script>`;

const REAL_PAGE = `<!doctype html>
<html><head>
<title>Used BYD Yuan PLUS 2024 for Sale</title>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Car",
 "name":"Used BYD Yuan PLUS 2024","brand":{"@type":"Brand","name":"BYD"},
 "offers":{"@type":"Offer","price":"13226","priceCurrency":"USD"},
 "fuelType":"BEV","vehicleModelDate":"2024","mileageFromOdometer":"107,000",
 "image":["https://cdn.example/byd-1.jpg","https://cdn.example/byd-2.jpg"]}
</script></head>
<body><h1>Used BYD Yuan PLUS 2024</h1></body></html>`;

function listen(handler: (cookie: string) => { status: number; body: string }): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const { status, body } = handler(req.headers.cookie || '');
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, base: `http://127.0.0.1:${port}/products/byd` });
    });
  });
}

afterEach(() => {
  resetCookieJar();
});

describe('cookie challenge detection', () => {
  it('recognises a small script that writes a cookie and reloads', () => {
    expect(looksLikeCookieChallenge(CHALLENGE)).toBe(true);
  });

  it('recognises an obfuscated handshake that indexes document', () => {
    const obfuscated = `<script>var k=["cookie"];document[k[0]]="__tst=1#;";var e=["location.href=location.href"];setTimeout(e[0],10);</script>`;
    expect(looksLikeCookieChallenge(obfuscated)).toBe(true);
  });

  it('does not mistake a real page for a challenge', () => {
    expect(looksLikeCookieChallenge(REAL_PAGE)).toBe(false);
    expect(looksLikeCookieChallenge('')).toBe(false);
    expect(looksLikeCookieChallenge('<html><body>plain</body></html>')).toBe(false);
  });

  it('ignores a page that mentions cookies but has real content', () => {
    const page = `${'<p>We use cookies to improve your experience.</p>'.repeat(20)}<script>location.reload()</script>`;
    expect(looksLikeCookieChallenge(page)).toBe(false);
  });

  it('does not run a challenge script that never yields cookies', () => {
    const noop = `<script>document.cookie="";location.href=location.href;</script>`;
    expect(solveCookieChallenge(noop, 'https://example.com/')).toEqual([]);
  });

  it('returns no cookies for a body that is not a challenge', () => {
    expect(solveCookieChallenge(REAL_PAGE, 'https://example.com/')).toEqual([]);
  });

  it('survives a script that throws', () => {
    const broken = `<script>document.cookie = missing.value; location.href=location.href;</script>`;
    expect(solveCookieChallenge(broken, 'https://example.com/')).toEqual([]);
  });
});

describe('solving the handshake', () => {
  it('extracts the cookies the script would set', () => {
    const cookies = solveCookieChallenge(CHALLENGE, 'https://example.com/');
    expect(cookies).toEqual([{ name: 'gate', value: 'abc123#' }]);
  });
});

describe('scanning a gated detail page', () => {
  it('re-fetches with the challenge cookies and extracts the car', async () => {
    const { server, base } = await listen((cookie) =>
      cookie.includes('gate=abc123') ? { status: 200, body: REAL_PAGE } : { status: 200, body: CHALLENGE }
    );

    try {
      const result = await scanCarUrl(base);
      expect(result.count).toBe(1);
      const car = result.cars[0];
      expect(car.name).toContain('BYD Yuan PLUS');
      expect(car.price).toBe(13226);
      expect(car.currency).toBe('USD');
      expect(car.fuel).toBe('BEV');
      expect(car.mileage).toBe('107000');
      expect(car.image).toContain('byd-1.jpg');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
