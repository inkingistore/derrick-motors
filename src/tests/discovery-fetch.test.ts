import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isPrivateAddress, assertPublicHost, fetchText, fetchBinary, resetHostLocks } from '../lib/fetch-html';
import { config } from '../config';

/**
 * The fetch layer is the security boundary: discovery only ever makes requests
 * an administrator's sources justify, and never one that reaches into the host
 * network. `isPrivateAddress` decides that, so it is tested directly.
 */

import { extractLinks } from '../services/discovery/providers/shared';

describe('extractLinks', () => {
  const base = 'https://dealer.example/inventory';

  it('keeps same-host page links and follows the detail pattern', () => {
    const html = `
      <link rel="stylesheet" href="/assets/InventoryView-abc.css">
      <script src="/assets/app.js"></script>
      <a href="/vehicle/byd-yuan-plus">BYD Yuan Plus</a>
      <a href="/inventory">Inventory</a>
      <a href="https://elsewhere.example/vehicle/x">off host</a>
      <a href="#top">top</a>`;
    const links = extractLinks(html, base, /(car|vehicle|inventory|stock|detail)/i);

    expect(links).toContain('https://dealer.example/vehicle/byd-yuan-plus');
    expect(links).toContain('https://dealer.example/inventory');
    // Assets and off-host links are never pages to read.
    expect(links.some((l) => l.endsWith('.css'))).toBe(false);
    expect(links.some((l) => l.endsWith('.js'))).toBe(false);
    expect(links.some((l) => l.includes('elsewhere.example'))).toBe(false);
    expect(links.some((l) => l.endsWith('#top'))).toBe(false);
  });

  it('returns each link once', () => {
    const html = `<a href="/vehicle/a">a</a><a href="/vehicle/a">a again</a>`;
    expect(extractLinks(html, base, /vehicle/i)).toEqual(['https://dealer.example/vehicle/a']);
  });
});

describe('isPrivateAddress', () => {
  it('refuses loopback, private and link-local IPv4', () => {
    for (const ip of [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.5',
      '172.16.4.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254', // cloud instance metadata
      '100.64.0.1', // carrier-grade NAT
      '0.0.0.0',
      '224.0.0.1', // multicast
      '240.0.0.1', // reserved
      '192.0.2.10', // TEST-NET-1
      '198.51.100.10', // TEST-NET-2
      '203.0.113.10', // TEST-NET-3
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it('allows ordinary public IPv4', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '142.250.185.78', '172.32.0.1', '11.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('refuses IPv6 loopback, unique-local, link-local and multicast', () => {
    for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '64:ff9b::7f00:1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('unwraps an IPv4-mapped IPv6 address before deciding', () => {
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false);
  });

  it('refuses anything that is not an address at all', () => {
    expect(isPrivateAddress('not-an-ip')).toBe(true);
    expect(isPrivateAddress('')).toBe(true);
  });
});

describe('assertPublicHost', () => {
  it('refuses a literal private address without any lookup', async () => {
    const result = await assertPublicHost('127.0.0.1');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('private-address');
  });

  it('accepts a literal public address', async () => {
    expect(await assertPublicHost('8.8.8.8')).toEqual({ ok: true });
  });
});

describe('fetchText', () => {
  const originalAllowPrivate = config.discovery.allowPrivateHosts;
  const originalInterval = config.discovery.minRequestIntervalMs;

  function textResponse(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
    const status = init.status ?? 200;
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: {
        get: (name: string) =>
          init.headers?.[name.toLowerCase()] ?? init.headers?.[name] ?? null,
      },
      arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    } as unknown as Response;
  }

  beforeEach(() => {
    // The transport tests below are about parsing and limits, not DNS; the SSRF
    // rule itself is covered above.
    config.discovery.allowPrivateHosts = true;
    // Politeness between same-host requests would make a redirect loop take
    // seconds of real time; the delay logic is not what these tests check.
    config.discovery.minRequestIntervalMs = 0;
    resetHostLocks();
  });

  afterEach(() => {
    config.discovery.allowPrivateHosts = originalAllowPrivate;
    config.discovery.minRequestIntervalMs = originalInterval;
    vi.unstubAllGlobals();
    resetHostLocks();
  });

  it('returns the body of a successful request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('<html>ok</html>', { headers: { 'content-type': 'text/html' } })));
    const result = await fetchText('https://example.com/cars', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('<html>ok</html>');
  });

  it('refuses a content type outside the allow-list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('binary', { headers: { 'content-type': 'application/pdf' } })));
    const result = await fetchText('https://example.com/file.pdf', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe(true);
    expect(result.error).toContain('content-type-not-allowed');
  });

  it('refuses a body larger than the limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => textResponse('x'.repeat(1000), { headers: { 'content-type': 'text/html' } }))
    );
    const result = await fetchText('https://example.com/big', { respectRobots: false, retries: 0, maxBytes: 100 });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('too-large');
  });

  it('follows a redirect but re-validates the destination protocol', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) =>
        String(url).includes('/start')
          ? textResponse('', { status: 302, headers: { location: 'file:///etc/passwd' } })
          : textResponse('ok', { headers: { 'content-type': 'text/html' } })
      )
    );
    const result = await fetchText('https://example.com/start', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('unsupported-protocol');
  });

  it('gives up after too many redirects rather than looping', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => textResponse('', { status: 302, headers: { location: 'https://example.com/loop' } }))
    );
    const result = await fetchText('https://example.com/loop', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('too-many-redirects');
  });

  it('reports a redirect with no location instead of crashing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('', { status: 301 })));
    const result = await fetchText('https://example.com/x', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('redirect-without-location');
  });

  it('solves a cookie handshake and retries with the cookies it set', async () => {
    const challenge = `<script>document.cookie="gate=ok;";location.href=location.href;</script>`;
    const real = '<html><body>real listing page</body></html>';
    let calls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        calls += 1;
        const cookie = String((init?.headers as Record<string, string> | undefined)?.cookie ?? '');
        return textResponse(cookie.includes('gate=ok') ? real : challenge, { headers: { 'content-type': 'text/html' } });
      })
    );

    const result = await fetchText('https://example.com/gated', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(true);
    expect(result.text).toBe(real);
    // One request for the handshake, one for the page: not a retry loop.
    expect(calls).toBe(2);
  });

  it('blocks a request when robots disallows it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) =>
        String(url).endsWith('/robots.txt')
          ? textResponse('User-agent: *\nDisallow: /', { headers: { 'content-type': 'text/plain' } })
          : textResponse('<html></html>', { headers: { 'content-type': 'text/html' } })
      )
    );
    const result = await fetchText('https://example.com/blocked', { retries: 0 });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe(true);
    expect(result.error).toContain('robots:');
  });
});

describe('fetchBinary', () => {
  const originalAllowPrivate = config.discovery.allowPrivateHosts;
  const originalInterval = config.discovery.minRequestIntervalMs;

  beforeEach(() => {
    config.discovery.allowPrivateHosts = true;
    config.discovery.minRequestIntervalMs = 0;
    resetHostLocks();
  });

  afterEach(() => {
    config.discovery.allowPrivateHosts = originalAllowPrivate;
    config.discovery.minRequestIntervalMs = originalInterval;
    vi.unstubAllGlobals();
    resetHostLocks();
  });

  it('accepts an image content type and returns a buffer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer,
      }))
    );
    const result = await fetchBinary('https://cdn.example.com/a.jpg', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(true);
    expect(result.buffer?.length).toBe(3);
  });

  it('refuses an HTML response where an image was expected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? 'text/html' : null) },
        arrayBuffer: async () => new Uint8Array(Buffer.from('<html></html>')).buffer,
      }))
    );
    const result = await fetchBinary('https://cdn.example.com/not-an-image', { respectRobots: false, retries: 0 });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe(true);
    expect(result.error).toContain('content-type-not-allowed');
  });
});
