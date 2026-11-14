import { afterEach, describe, expect, it } from 'vitest';
import { metaGraphBaseUrl } from '../services/whatsapp';

/**
 * The Graph origin is configurable so a controlled end-to-end test can point at
 * a loopback mock. That escape hatch must never be usable in production, and a
 * base URL with a path/query must never be accepted.
 */

const original = {
  NODE_ENV: process.env.NODE_ENV,
  WA_GRAPH_BASE_URL: process.env.WA_GRAPH_BASE_URL,
};

afterEach(() => {
  if (original.NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = original.NODE_ENV;
  if (original.WA_GRAPH_BASE_URL === undefined) delete process.env.WA_GRAPH_BASE_URL;
  else process.env.WA_GRAPH_BASE_URL = original.WA_GRAPH_BASE_URL;
});

describe('Meta Graph origin guard', () => {
  it('defaults to the Meta host', () => {
    delete process.env.WA_GRAPH_BASE_URL;
    expect(metaGraphBaseUrl()).toBe('https://graph.facebook.com');
  });

  it('allows a loopback HTTP mock outside production', () => {
    process.env.NODE_ENV = 'test';
    process.env.WA_GRAPH_BASE_URL = 'http://127.0.0.1:4321';
    expect(metaGraphBaseUrl()).toBe('http://127.0.0.1:4321');
  });

  it('allows localhost outside production', () => {
    process.env.NODE_ENV = 'test';
    process.env.WA_GRAPH_BASE_URL = 'http://localhost:4321';
    expect(metaGraphBaseUrl()).toBe('http://localhost:4321');
  });

  it('rejects a non-loopback mock outside production', () => {
    process.env.NODE_ENV = 'test';
    process.env.WA_GRAPH_BASE_URL = 'https://example.com';
    expect(() => metaGraphBaseUrl()).toThrow(/loopback/);
  });

  it('rejects a base URL with a path or query', () => {
    process.env.NODE_ENV = 'test';
    process.env.WA_GRAPH_BASE_URL = 'https://graph.facebook.com/v26.0';
    expect(() => metaGraphBaseUrl()).toThrow(/origin/);
    process.env.WA_GRAPH_BASE_URL = 'https://graph.facebook.com?x=1';
    expect(() => metaGraphBaseUrl()).toThrow(/origin/);
  });

  it('refuses a loopback mock in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.WA_GRAPH_BASE_URL = 'http://127.0.0.1:4321';
    expect(() => metaGraphBaseUrl()).toThrow(/production/);
  });

  it('allows the Meta host in production, with a trailing slash', () => {
    process.env.NODE_ENV = 'production';
    process.env.WA_GRAPH_BASE_URL = 'https://graph.facebook.com/';
    expect(metaGraphBaseUrl()).toBe('https://graph.facebook.com');
  });
});
