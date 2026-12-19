import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadHarness() {
  const source = fs.readFileSync(path.resolve(process.cwd(), 'public/admin/admin.js'), 'utf8');
  const start = source.indexOf('const WA_CACHE_TTL_MS');
  const end = source.indexOf("$('#waReplyBtn')?.addEventListener('click', sendWhatsAppReply);");
  if (start < 0 || end < 0) throw new Error('Could not extract WhatsApp cache block from admin.js');
  const block = source.slice(start, end);

  const calls: Array<{ url: string; options: any }> = [];
  let now = 1_000_000;
  let numbersRenderCount = 0;
  let templatesRenderCount = 0;
  const state: any = {
    numbersRenders: [] as any[],
    templateRenders: [] as any[],
    toast: [] as any[],
  };

  const apiResponses = new Map<string, any | Error>();
  const api = vi.fn(async (url: string, options: any = {}) => {
    calls.push({ url, options });
    const v = apiResponses.get(url);
    if (v instanceof Error) throw v;
    if (typeof v === 'function') return await v(url, options);
    if (v === undefined) throw new Error('unexpected api call: ' + url);
    return v;
  });

  function makeEl(tag = 'div') {
    const el: any = { tagName: tag.toUpperCase(), className: '', style: {}, innerHTML: '', children: [] as any[], _listeners: {} as Record<string, Function[]> };
    el.appendChild = (child: any) => { el.children.push(child); child.parentNode = el; return child; };
    el.addEventListener = (ev: string, fn: Function) => { (el._listeners[ev] ||= []).push(fn); };
    el.querySelector = (sel: string) => {
      // minimal selector support for attribute selectors used by the code under test
      const m = sel.match(/^\[([a-z0-9-]+)\]$/i);
      if (m) {
        const attr = m[1];
        const has = (html: string) => new RegExp('\\b' + attr.replace(/[-]/g, '[-]') + '(?=[\\s>])').test(html);
        if (has(el.innerHTML)) return { addEventListener: () => {}, _matched: sel, innerHTML: el.innerHTML };
        for (const child of el.children) { const found = child.querySelector?.(sel); if (found) return found; }
      }
      return null;
    };
    return el;
  }
  const elements: Record<string, any> = {
    '#waNumberList': makeEl('div'),
    '#waTemplateList': makeEl('div'),
  };
  const $ = (sel: string) => elements[sel] || null;

  const sandbox: any = {
    WA_CACHE_TTL_MS: 60000,
    waNumbersCache: null,
    waNumbersInflight: null,
    waNumbersRequestToken: 0,
    waTemplatesCache: null,
    waTemplatesInflight: null,
    waTemplatesRequestToken: 0,
    currentSession: { isAdmin: true },
    Date: { now: () => now },
    api,
    $,
    escapeHtml: (s: any) => String(s ?? ''),
    showToast: (...args: any[]) => state.toast.push(args),
    renderWhatsAppNumbers: (numbers: any[], employees: any[]) => { numbersRenderCount++; state.numbersRenders.push({ numbers: JSON.parse(JSON.stringify(numbers)), employees: JSON.parse(JSON.stringify(employees)) }); },
    renderWhatsAppTemplates: (templates: any[]) => { templatesRenderCount++; state.templateRenders.push(JSON.parse(JSON.stringify(templates))); },
    console,
    Promise,
    setTimeout,
    clearTimeout,
    window: {},
    document: { createElement: (tag: string) => makeEl(tag) },
  };

  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  // Expose lexical bindings created by the block (let/const are not context properties).
  vm.runInContext("this.__wa = { get numbersCache(){return waNumbersCache;}, set numbersCache(v){waNumbersCache=v;}, get numbersInflight(){return waNumbersInflight;}, set numbersInflight(v){waNumbersInflight=v;}, get numbersToken(){return waNumbersRequestToken;}, set numbersToken(v){waNumbersRequestToken=v;}, get templatesCache(){return waTemplatesCache;}, set templatesCache(v){waTemplatesCache=v;}, get templatesInflight(){return waTemplatesInflight;}, set templatesInflight(v){waTemplatesInflight=v;}, get templatesToken(){return waTemplatesRequestToken;}, set templatesToken(v){waTemplatesRequestToken=v;}, loadNumbers:(...a)=>loadWhatsAppNumbers(...a), loadTemplates:(...a)=>loadWhatsAppTemplates(...a) };", sandbox);
  const wa = sandbox.__wa;
  // Override DOM renderers with spies (the block defines the real ones).
  sandbox.renderWhatsAppNumbers = (numbers: any[], employees: any[]) => { numbersRenderCount++; state.numbersRenders.push({ numbers: JSON.parse(JSON.stringify(numbers)), employees: JSON.parse(JSON.stringify(employees)) }); };
  sandbox.renderWhatsAppTemplates = (templates: any[]) => { templatesRenderCount++; state.templateRenders.push(JSON.parse(JSON.stringify(templates))); };

  return {
    sandbox,
    wa,
    calls,
    state,
    api,
    elements,
    setNow: (v: number) => { now = v; },
    setApiResponse: (url: string, v: any) => { apiResponses.set(url, v); },
    get numbersRenderCount() { return numbersRenderCount; },
    get templatesRenderCount() { return templatesRenderCount; },
  };
}

describe('WhatsApp admin cache (numbers/templates)', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('manual/forced refresh fetches numbers and templates from network', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+250700000001', phoneNumberId: '111', hasToken: false, registrationState: 'local' }] });
    h.setApiResponse('/api/admin/employees', { employees: [{ id: 9, name: 'Alice' }] });
    h.setApiResponse('/api/whatsapp/templates', { templates: [{ name: 'hello', language: 'en', status: 'APPROVED' }] });

    await h.wa.loadNumbers({ force: true });
    await h.wa.loadTemplates({ force: true });

    expect(h.calls.filter(c => c.url === '/api/whatsapp/numbers')).toHaveLength(1);
    expect(h.calls.filter(c => c.url === '/api/whatsapp/templates')).toHaveLength(1);
    expect(h.state.numbersRenders.at(-1).numbers[0].hasToken).toBe(false);
  });

  it('fresh cache is reused for ordinary loads (no extra network request)', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: false }] });
    h.setApiResponse('/api/admin/employees', { employees: [] });
    h.setApiResponse('/api/whatsapp/templates', { templates: [{ name: 't1', language: 'en' }] });

    await h.wa.loadNumbers();
    await h.wa.loadTemplates();
    await h.wa.loadNumbers(); // should reuse fresh cache
    await h.wa.loadTemplates();

    expect(h.calls.filter(c => c.url === '/api/whatsapp/numbers')).toHaveLength(1);
    expect(h.calls.filter(c => c.url === '/api/whatsapp/templates')).toHaveLength(1);
  });

  it('expired cache triggers a network request', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: false }] });
    h.setApiResponse('/api/admin/employees', { employees: [] });

    await h.wa.loadNumbers();
    h.setNow(1_000_000 + 60_001); // past 60s TTL
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: true }] });
    await h.wa.loadNumbers();

    expect(h.calls.filter(c => c.url === '/api/whatsapp/numbers')).toHaveLength(2);
    expect(h.state.numbersRenders.at(-1).numbers[0].hasToken).toBe(true);
  });

  it('failed refresh preserves last-known-good data', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: false }] });
    h.setApiResponse('/api/admin/employees', { employees: [] });
    await h.wa.loadNumbers();

    h.setNow(1_000_000 + 61_000);
    h.setApiResponse('/api/whatsapp/numbers', new Error('The request took too long. Check the connection and try again.'));
    const err: any = new Error('The request took too long. Check the connection and try again.');
    err.code = 'request_timeout';
    h.setApiResponse('/api/whatsapp/numbers', err);

    const result = await h.wa.loadNumbers();
    expect(result).toBeNull();
    // last good render is still the original data (render called again to preserve view)
    expect(h.state.numbersRenders.at(-1).numbers[0].hasToken).toBe(false);
    expect(h.wa.numbersCache.numbers[0].hasToken).toBe(false);
  });

  it('concurrent loads do not create duplicate network requests', async () => {
    const h = loadHarness();
    let resolveNumbers!: (v: any) => void;
    let resolveEmployees!: (v: any) => void;
    h.setApiResponse('/api/whatsapp/numbers', () => new Promise(res => { resolveNumbers = res; }));
    h.setApiResponse('/api/admin/employees', () => new Promise(res => { resolveEmployees = res; }));

    const p1 = h.wa.loadNumbers({ force: true });
    const p2 = h.wa.loadNumbers({ force: true });
    const p3 = h.wa.loadNumbers();

    expect(h.calls.filter(c => c.url === '/api/whatsapp/numbers')).toHaveLength(1);
    expect(h.calls.filter(c => c.url === '/api/admin/employees')).toHaveLength(1);

    resolveEmployees({ employees: [] });
    resolveNumbers({ numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: true }] });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    expect(r1).toBe(r2);
    expect(r2).toBe(r3);
    expect(h.calls.filter(c => c.url === '/api/whatsapp/numbers')).toHaveLength(1);
  });

  it('older request cannot overwrite newer result', async () => {
    const h = loadHarness();
    let resolveOld!: (v: any) => void;
    h.setApiResponse('/api/whatsapp/templates', () => new Promise(res => { resolveOld = res; }));
    const pOld = h.wa.loadTemplates({ force: true }); // token 1, in flight

    // Simulate a newer request taking ownership (force path normally dedupes; this
    // emulates the stale-overwrite race the token guard protects against).
    h.wa.templatesInflight = null;
    h.setApiResponse('/api/whatsapp/templates', { templates: [{ name: 'new-template', language: 'en' }] });
    const pNew = h.wa.loadTemplates({ force: true }); // token 2
    await pNew;

    // Old resolves late - must not overwrite newer cache.
    resolveOld({ templates: [{ name: 'old-template', language: 'en' }] });
    await pOld;

    expect(h.wa.templatesCache.templates[0].name).toBe('new-template');
    expect(h.state.templateRenders.at(-1)[0].name).toBe('new-template');
  });

  it('successful forced reload after token save shows hasToken true', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: false, registrationState: 'local' }] });
    h.setApiResponse('/api/admin/employees', { employees: [] });
    await h.wa.loadNumbers();
    expect(h.state.numbersRenders.at(-1).numbers[0].hasToken).toBe(false);

    // Simulate save-token response followed by forced reload (what the UI does)
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: true, registrationState: 'local' }] });
    await h.wa.loadNumbers({ force: true });

    expect(h.state.numbersRenders.at(-1).numbers[0].hasToken).toBe(true);
    expect(h.calls.filter(c => c.url === '/api/whatsapp/numbers')).toHaveLength(2);
  });

  it('force bypasses a fresh TTL cache (manual refresh)', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/templates', { templates: [{ name: 'old', language: 'en' }] });
    await h.wa.loadTemplates();
    expect(h.calls.filter(c => c.url === '/api/whatsapp/templates')).toHaveLength(1);

    // still fresh, but force must bypass
    h.setNow(1_000_000 + 5_000);
    h.setApiResponse('/api/whatsapp/templates', { templates: [{ name: 'new', language: 'en' }] });
    await h.wa.loadTemplates({ force: true });

    expect(h.calls.filter(c => c.url === '/api/whatsapp/templates')).toHaveLength(2);
    expect(h.state.templateRenders.at(-1)[0].name).toBe('new');
  });

  it('failed refresh with previous data renders retry button with correct selector (templates + numbers)', async () => {
    const h = loadHarness();
    h.setApiResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, displayNumber: '+1', phoneNumberId: '111', hasToken: false }] });
    h.setApiResponse('/api/admin/employees', { employees: [] });
    h.setApiResponse('/api/whatsapp/templates', { templates: [{ name: 't1', language: 'en' }] });
    await h.wa.loadNumbers();
    await h.wa.loadTemplates();

    h.setNow(1_000_000 + 61_000);
    const timeoutErr: any = new Error('The request took too long. Check the connection and try again.');
    timeoutErr.code = 'request_timeout';
    h.setApiResponse('/api/whatsapp/numbers', timeoutErr);
    h.setApiResponse('/api/whatsapp/templates', timeoutErr);
    await h.wa.loadNumbers();
    await h.wa.loadTemplates();

    const numList = h.elements['#waNumberList'];
    const tplList = h.elements['#waTemplateList'];

    const numNote = numList.children.find((c: any) => String(c.innerHTML).includes('data-wa-numbers-retry'));
    const tplNote = tplList.children.find((c: any) => String(c.innerHTML).includes('data-wa-templates-retry'));
    expect(numNote).toBeTruthy();
    expect(tplNote).toBeTruthy();

    // Correct boolean attribute markup (no stray quote before >)
    expect(numNote.innerHTML).toContain('data-wa-numbers-retry>Retry</button>');
    expect(numNote.innerHTML).not.toContain('data-wa-numbers-retry">Retry');
    expect(tplNote.innerHTML).toContain('data-wa-templates-retry>Retry</button>');
    expect(tplNote.innerHTML).not.toContain('data-wa-templates-retry">Retry');

    // Selector used by production code can find the button
    expect(numNote.querySelector('[data-wa-numbers-retry]')).toBeTruthy();
    expect(tplNote.querySelector('[data-wa-templates-retry]')).toBeTruthy();
  });
});

function loadSaveTokenHarness() {
  const source = fs.readFileSync(path.resolve(process.cwd(), 'public/admin/admin.js'), 'utf8');
  const start = source.indexOf('/* Save Token reliability helpers');
  const end = source.indexOf("$('#waNumbersRefreshBtn')?.addEventListener");
  if (start < 0 || end < 0) throw new Error('Could not extract Save Token helper block from admin.js');
  const block = source.slice(start, end);

  const calls: Array<{ url: string; options: any }> = [];
  const responses = new Map<string, any | Error | Function>();
  const state = { toasts: [] as any[], reloads: [] as any[] };
  const api = vi.fn(async (url: string, options: any = {}) => {
    calls.push({ url, options });
    const response = responses.get(url);
    if (response instanceof Error) throw response;
    if (typeof response === 'function') return await response(url, options);
    if (response === undefined) throw new Error('unexpected api call: ' + url);
    return response;
  });
  let loadNumbersImpl: ((options: any) => any) | null = null;
  const loadWhatsAppNumbers = vi.fn(async (options: any = {}) => {
    state.reloads.push(options);
    if (typeof loadNumbersImpl === 'function') return await loadNumbersImpl(options);
    const data = await api('/api/whatsapp/numbers');
    return { numbers: Array.isArray(data?.numbers) ? data.numbers : [] };
  });

  const sandbox: any = {
    api,
    showToast: (...args: any[]) => state.toasts.push(args),
    loadWhatsAppNumbers,
    console,
    Promise,
    Set,
    Number,
    String,
    JSON,
    Array,
    RegExp,
    Error,
    Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext('this.__save = saveWhatsAppNumberToken; this.__check = checkWhatsAppTokenStatus;', sandbox);

  function button(value: string) {
    const input: any = { value, focus: vi.fn() };
    const row: any = {
      querySelector: (sel: string) => sel === '[data-wa-token-input="1"]' ? input : null,
    };
    const el: any = {
      dataset: { waNumberSaveToken: '1' },
      textContent: 'Save Token',
      disabled: false,
      attrs: {} as Record<string, string>,
      setAttribute(key: string, value: string) { this.attrs[key] = value; },
      removeAttribute(key: string) { delete this.attrs[key]; },
      closest(sel: string) { return sel === '.list-row' ? row : null; },
    };
    return { el, input, row };
  }

  return {
    sandbox,
    api,
    calls,
    state,
    loadWhatsAppNumbers,
    save: sandbox.__save as (btn: any) => Promise<void>,
    check: sandbox.__check as (id: number) => Promise<any>,
    setResponse: (url: string, response: any) => responses.set(url, response),
    setLoadNumbersImpl: (fn: ((options: any) => any) | null) => { loadNumbersImpl = fn; },
    button,
  };
}

describe('WhatsApp admin Save Token reliability', () => {
  beforeEach(() => { vi.useRealTimers(); });

  it('duplicate clicks do not create duplicate submissions and show a loading state', async () => {
    const h = loadSaveTokenHarness();
    let resolvePost!: (v: any) => void;
    h.setResponse('/api/whatsapp/numbers/1/token', () => new Promise((resolve) => { resolvePost = resolve; }));
    h.setResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, hasToken: true }] });
    const { el } = h.button('secret-token');

    const first = h.save(el);
    const second = h.save(el);
    expect(h.calls.filter((c) => c.url === '/api/whatsapp/numbers/1/token')).toHaveLength(1);
    expect(el.disabled).toBe(true);
    expect(el.textContent).toBe('Saving…');
    expect(el.attrs['aria-busy']).toBe('true');

    resolvePost({ ok: true });
    await Promise.all([first, second]);
    expect(el.disabled).toBe(false);
    expect(el.textContent).toBe('Save Token');
    expect(el.attrs['aria-busy']).toBeUndefined();
  });

  it('does not clear the input on failure and maps database errors safely', async () => {
    const h = loadSaveTokenHarness();
    const error: any = new Error('raw database detail');
    error.status = 500;
    error.code = 'whatsapp_token_db_error';
    h.setResponse('/api/whatsapp/numbers/1/token', error);
    const { el, input } = h.button('keep-this-token');

    await h.save(el);

    expect(input.value).toBe('keep-this-token');
    expect(el.disabled).toBe(false);
    expect(h.state.toasts.at(-1)).toEqual([expect.stringContaining('database error'), 'error']);
  });

  it('successful save force-refreshes numbers and clears the input only after hasToken is true', async () => {
    const h = loadSaveTokenHarness();
    h.setResponse('/api/whatsapp/numbers/1/token', { ok: true });
    h.setResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, hasToken: true }] });
    const { el, input } = h.button('secret-token');

    await h.save(el);

    expect(h.loadWhatsAppNumbers).toHaveBeenCalledWith({ force: true });
    expect(input.value).toBe('');
    expect(h.state.toasts.at(-1)).toEqual([expect.stringContaining('saved securely'), 'success']);
  });

  it('timeout checks safe hasToken status and clears input only when persistence is confirmed', async () => {
    const h = loadSaveTokenHarness();
    const timeout: any = new Error('The request took too long.');
    timeout.code = 'request_timeout';
    timeout.category = 'timeout';
    h.setResponse('/api/whatsapp/numbers/1/token', timeout);
    h.setResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, hasToken: true }] });
    const { el, input } = h.button('timeout-token');

    await h.save(el);

    const statusCall = h.calls.find((c) => c.url === '/api/whatsapp/numbers');
    expect(statusCall?.options.timeoutMs).toBe(15000);
    expect(input.value).toBe('');
    expect(h.state.toasts.at(-1)[0]).toContain('timed out');
    expect(h.state.toasts.at(-1)[0]).toContain('confirmed');
  });

  it('timeout with hasToken false preserves the input and reports uncertain persistence', async () => {
    const h = loadSaveTokenHarness();
    const timeout: any = new Error('The request took too long.');
    timeout.code = 'request_timeout';
    h.setResponse('/api/whatsapp/numbers/1/token', timeout);
    h.setResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, hasToken: false }] });
    const { el, input } = h.button('uncertain-token');

    await h.save(el);

    expect(input.value).toBe('uncertain-token');
    expect(h.state.toasts.at(-1)).toEqual([expect.stringContaining('persistence is uncertain'), 'error']);
    expect(el.disabled).toBe(false);
  });

  it('successful POST but fresh refresh confirms hasToken false preserves input and does not claim success', async () => {
    const h = loadSaveTokenHarness();
    h.setResponse('/api/whatsapp/numbers/1/token', { ok: true });
    h.setResponse('/api/whatsapp/numbers', { numbers: [{ id: 1, hasToken: false }] });
    const { el, input } = h.button('keep-me');

    await h.save(el);

    expect(h.loadWhatsAppNumbers).toHaveBeenCalledWith({ force: true });
    expect(input.value).toBe('keep-me');
    expect(h.state.toasts.at(-1)?.[1]).toBe('error');
    expect(h.state.toasts.at(-1)?.[0]).toContain('did not confirm the token is saved');
    expect(h.state.toasts.at(-1)?.[0]).not.toContain('saved securely');
  });

  it('successful POST followed by failed refresh preserves input and reports status unconfirmed (no Missing claim)', async () => {
    const h = loadSaveTokenHarness();
    h.setResponse('/api/whatsapp/numbers/1/token', { ok: true });
    h.setLoadNumbersImpl(async () => { throw new Error('network down'); });
    const { el, input } = h.button('keep-me-too');

    await h.save(el);

    expect(input.value).toBe('keep-me-too');
    expect(h.state.toasts.at(-1)?.[1]).toBe('error');
    expect(h.state.toasts.at(-1)?.[0]).toContain('status could not be confirmed');
    expect(h.state.toasts.at(-1)?.[0]).not.toContain('Missing');
    expect(el.disabled).toBe(false);
    expect(el.textContent).toBe('Save Token');
  });

  it('successful POST followed by stale/null refresh preserves input and allows safe refresh without resubmitting token', async () => {
    const h = loadSaveTokenHarness();
    h.setResponse('/api/whatsapp/numbers/1/token', { ok: true });
    h.setLoadNumbersImpl(async () => null);
    const { el, input } = h.button('keep-me-null');

    await h.save(el);

    expect(h.calls.filter((c) => c.url === '/api/whatsapp/numbers/1/token')).toHaveLength(1);
    expect(input.value).toBe('keep-me-null');
    expect(h.state.toasts.at(-1)?.[0]).toContain('status could not be confirmed');
    expect(h.state.toasts.at(-1)?.[0]).not.toContain('Missing');
    expect(el.disabled).toBe(false);
  });
});
