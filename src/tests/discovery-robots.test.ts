import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { canFetch, clearRobotsCache, robotsUserAgent } from '../lib/robots';

/**
 * robots.txt is the boundary between permitted research and something we have no
 * business doing. The tests below pin the fail-closed cases in particular: an
 * unreachable robots file must never be read as permission.
 */

function robotsResponse(body: string, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
  } as unknown as Response;
}

function stubFetch(handler: (url: string) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => handler(String(input))));
}

beforeEach(() => {
  clearRobotsCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearRobotsCache();
});

describe('robotsUserAgent', () => {
  it('reports the product token the rules are matched against', () => {
    expect(robotsUserAgent()).toBe('DerrickMotors-DiscoveryBot');
  });
});

describe('canFetch', () => {
  it('allows a path when robots.txt publishes no matching rule', async () => {
    stubFetch(() => robotsResponse('User-agent: *\nDisallow: /private'));
    const decision = await canFetch('https://example.com/cars/1');
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe('allowed-by-robots');
  });

  it('disallows a matching path', async () => {
    stubFetch(() => robotsResponse('User-agent: *\nDisallow: /private'));
    const decision = await canFetch('https://example.com/private/listings');
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('disallowed-by-robots');
  });

  it('lets a longer Allow override a shorter Disallow', async () => {
    stubFetch(() => robotsResponse('User-agent: *\nDisallow: /cars\nAllow: /cars/public'));
    expect((await canFetch('https://example.com/cars/public/1')).allowed).toBe(true);
    expect((await canFetch('https://example.com/cars/secret/1')).allowed).toBe(false);
  });

  it('lets Allow win a tie, as RFC 9309 requires', async () => {
    stubFetch(() => robotsResponse('User-agent: *\nDisallow: /a\nAllow: /a'));
    expect((await canFetch('https://example.com/a')).allowed).toBe(true);
  });

  it('honours a wildcard and an end anchor', async () => {
    stubFetch(() => robotsResponse('User-agent: *\nDisallow: /*.json$\nDisallow: /search*'));
    expect((await canFetch('https://example.com/data.json')).allowed).toBe(false);
    expect((await canFetch('https://example.com/data.json?x=1')).allowed).toBe(true);
    expect((await canFetch('https://example.com/search?q=ev')).allowed).toBe(false);
  });

  it('prefers a group naming our bot over the wildcard group', async () => {
    stubFetch(() =>
      robotsResponse(
        'User-agent: *\nDisallow: /\n\nUser-agent: DerrickMotors-DiscoveryBot\nDisallow: /admin'
      )
    );
    expect((await canFetch('https://example.com/cars')).allowed).toBe(true);
    expect((await canFetch('https://example.com/admin')).allowed).toBe(false);
  });

  it('reports a Crawl-delay the caller can respect', async () => {
    stubFetch(() => robotsResponse('User-agent: *\nCrawl-delay: 5\nDisallow:'));
    const decision = await canFetch('https://example.com/cars');
    expect(decision.crawlDelaySec).toBe(5);
  });

  it('treats a 404 as "no restrictions published"', async () => {
    stubFetch(() => robotsResponse('', 404));
    expect((await canFetch('https://example.com/cars')).allowed).toBe(true);
  });

  it('fails closed on a 5xx robots file', async () => {
    stubFetch(() => robotsResponse('', 500));
    const decision = await canFetch('https://example.com/cars');
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('robots-unreachable');
  });

  it('fails closed when robots.txt cannot be reached at all', async () => {
    stubFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    const decision = await canFetch('https://example.com/cars');
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('robots-unreachable');
  });

  it('reads rules from the URL\'s own origin, never another host\'s', async () => {
    const seen: string[] = [];
    stubFetch((url) => {
      seen.push(url);
      return robotsResponse(url.includes('other.example') ? 'User-agent: *\nDisallow: /' : 'User-agent: *\nDisallow: /x');
    });
    await canFetch('https://allowed.example/cars');
    expect(seen[0]).toBe('https://allowed.example/robots.txt');
  });

  it('refuses anything that is not http or https', async () => {
    const decision = await canFetch('ftp://example.com/file');
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('unsupported-protocol');
  });

  it('refuses a malformed URL', async () => {
    const decision = await canFetch('not a url');
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('malformed-url');
  });

  it('caches the robots file so one pass does not re-fetch it per URL', async () => {
    const spy = vi.fn(async () => robotsResponse('User-agent: *\nDisallow: /x'));
    vi.stubGlobal('fetch', spy);
    await canFetch('https://example.com/a');
    await canFetch('https://example.com/b');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
