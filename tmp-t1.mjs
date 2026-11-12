import fs from 'node:fs';
const f = 'src/services/whatsapp.ts';
let s = fs.readFileSync(f, 'utf8');

// Add timeout constant after WA_VERSION line
const anchor1 = "const ACCESS_TOKEN = (process.env.WA_ACCESS_TOKEN || '').trim();";
const add1 = "const ACCESS_TOKEN = (process.env.WA_ACCESS_TOKEN || '').trim();\n" +
"const WA_REQUEST_TIMEOUT_MS = Math.min(60000, Math.max(5000, Number(process.env.WA_HTTP_TIMEOUT_MS || 15000)));\n" +
"function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {\n" +
"  let timer: NodeJS.Timeout | null = null;\n" +
"  const timeout = new Promise<never>((_, reject) => {\n" +
"    timer = setTimeout(() => reject(new Error(`WhatsApp request timed out after ${WA_REQUEST_TIMEOUT_MS}ms (${label})`)), WA_REQUEST_TIMEOUT_MS);\n" +
"  });\n" +
"  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });\n" +
"}";
if (!s.includes(anchor1)) { console.error('ANCHOR1'); process.exit(1); }
s = s.replace(anchor1, add1, 1);

// Wrap sendText fetch in AbortController + timeout. Replace the fetch call line.
const oldFetch = "  const res = await fetch(`https://graph.facebook.com/${WA_VERSION}/${senderId}/messages`, {\n    method: 'POST',\n    headers: {\n      'Content-Type': 'application/json',\n      Authorization: `Bearer ${ACCESS_TOKEN}`,\n    },\n    body: JSON.stringify({\n      messaging_product: 'whatsapp',\n      to,\n      type: 'text',\n      text: { body: text, preview_url: false },\n    }),\n  });";
const newFetch = "  const controller = new AbortController();\n  const timer = setTimeout(() => controller.abort(), WA_REQUEST_TIMEOUT_MS);\n  let res: Response;\n  try {\n    res = await fetch(`https://graph.facebook.com/${WA_VERSION}/${senderId}/messages`, {\n      method: 'POST',\n      headers: {\n        'Content-Type': 'application/json',\n        Authorization: `Bearer ${ACCESS_TOKEN}`,\n      },\n      body: JSON.stringify({\n        messaging_product: 'whatsapp',\n        to,\n        type: 'text',\n        text: { body: text, preview_url: false },\n      }),\n      signal: controller.signal,\n    });\n  } catch (err) {\n    clearTimeout(timer);\n    const msg = (err as Error)?.name === 'AbortError' ? `WhatsApp request timed out after ${WA_REQUEST_TIMEOUT_MS}ms` : (err as Error).message;\n    throw new Error(msg);\n  }\n  clearTimeout(timer);";
if (!s.includes(oldFetch)) { console.error('FETCH TEXT NOT FOUND'); process.exit(1); }
s = s.replace(oldFetch, newFetch, 1);

// Fix the variable declaration: res is now declared with let above; the original `const res` line replaced. But there's `const data: any = await res.json()`. res is let, fine. However `res` declared with `let res: Response;` requires Response type import. express not imported. Use `any`.
s = s.replace("  let res: Response;\n", "  let res: any;\n");

// Wrap sendTemplate fetch similarly
const oldFetch2 = "  const res = await fetch(`https://graph.facebook.com/${WA_VERSION}/${senderId}/messages`, {\n    method: 'POST',\n    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ACCESS_TOKEN}` },\n    body: JSON.stringify({\n      messaging_product: 'whatsapp',\n      to,\n      type: 'template',\n      template,\n    }),\n  });";
const newFetch2 = "  const controller2 = new AbortController();\n  const timer2 = setTimeout(() => controller2.abort(), WA_REQUEST_TIMEOUT_MS);\n  let res2: any;\n  try {\n    res2 = await fetch(`https://graph.facebook.com/${WA_VERSION}/${senderId}/messages`, {\n      method: 'POST',\n      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ACCESS_TOKEN}` },\n      body: JSON.stringify({\n        messaging_product: 'whatsapp',\n        to,\n        type: 'template',\n        template,\n      }),\n      signal: controller2.signal,\n    });\n  } catch (err) {\n    clearTimeout(timer2);\n    const msg = (err as Error)?.name === 'AbortError' ? `WhatsApp request timed out after ${WA_REQUEST_TIMEOUT_MS}ms` : (err as Error).message;\n    throw new Error(msg);\n  }\n  clearTimeout(timer2);\n  const res = res2;";
if (!s.includes(oldFetch2)) { console.error('FETCH TEMPLATE NOT FOUND'); process.exit(1); }
s = s.replace(oldFetch2, newFetch2, 1);

// Now the code after uses `res` (const data = await res.json()). But we reassigned res = res2. However there's `const res` originally? We replaced `const res = await fetch` with `const res = res2`? Actually newFetch2 ends with `const res = res2;` — but res was declared as `let res: any`? No, in sendTemplate there's no prior `let res`. Let me check: sendTemplate originally had `const res = await fetch(...)`. We replaced that whole const with code ending in `const res = res2;`. So res is const. Good. But there's also `const data: any = await res.json()`. Fine.

fs.writeFileSync(f, s);
console.log('OK timeout');
