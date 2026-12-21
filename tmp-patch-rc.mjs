import fs from 'fs';
let p='src/tests/whatsapp-routing-completion.test.ts';
let s=fs.readFileSync(p,'utf8');
const old = `vi.mock('../services/whatsapp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/whatsapp')>();
  return {
    ...actual,
    postWhatsAppMessage: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-text' }] }),
    sendText: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-text' }] }),
    sendTemplate: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-template' }] }),
  };
});`;
const neu = `const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof vi.fn>;
function mockMetaOk(id='wamid.mock-text') { fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({messages:[{id}]}), {status:200, headers:{'Content-Type':'application/json'}})); }
function mockMetaErr(status:number, message:string) { fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({error:{message}}), {status, headers:{'Content-Type':'application/json'}})); }
function mockMetaTimeout() { const e:any=new Error('aborted'); e.name='AbortError'; fetchMock.mockRejectedValueOnce(e); }`;
if(!s.includes(old)){ console.log('MISS'); process.exit(1); }
s=s.replace(old,neu);

// setup
s=s.replace(/beforeEach\(async \(\) => \{/, `beforeEach(async () => {\n  fetchMock = vi.fn();\n  globalThis.fetch = fetchMock as any;\n  process.env.WA_ACCESS_TOKEN = 'test-meta-token';`);
s=s.replace(/afterEach\(async \(\) => \{/, `afterEach(async () => {\n  globalThis.fetch = originalFetch;`);

// specific replacements
s=s.replaceAll("vi.mocked(whatsappService.postWhatsAppMessage).mockResolvedValueOnce({ messages: [{ id: 'wamid.shared-reply' }] } as any);", "mockMetaOk('wamid.shared-reply');");
s=s.replaceAll("expect(whatsappService.postWhatsAppMessage).toHaveBeenCalled();", "expect(fetchMock).toHaveBeenCalled();");
s=s.replaceAll(`const [senderId, payload, token] = vi.mocked(whatsappService.postWhatsAppMessage).mock.calls.at(-1) as any[];`,
`const fetchCall = fetchMock.mock.calls.at(-1) as any[];
    const fetchUrl = String(fetchCall[0] || '');
    const senderId = fetchUrl.split('/').slice(-2)[0];
    const payload = JSON.parse(String(fetchCall[1]?.body || '{}'));
    const token = String((fetchCall[1]?.headers?.Authorization || '')).replace(/^Bearer\\s+/, '');`);
s=s.replaceAll("vi.mocked(whatsappService.postWhatsAppMessage).mockRejectedValueOnce(new whatsappService.WhatsAppDeliveryOutcomeUnknownError('Meta request timed out'));", "mockMetaTimeout();");
s=s.replaceAll("expect(whatsappService.postWhatsAppMessage).toHaveBeenCalledTimes(1);", "expect(fetchMock).toHaveBeenCalledTimes(1);");
s=s.replaceAll("vi.mocked(whatsappService.postWhatsAppMessage).mockResolvedValue({ messages: [{ id: 'wamid.manual-template' }] });", "fetchMock.mockImplementation(async () => new Response(JSON.stringify({messages:[{id:'wamid.manual-template'}]}), {status:200, headers:{'Content-Type':'application/json'}}));");

fs.writeFileSync(p,s); console.log('OK');
