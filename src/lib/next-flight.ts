/**
 * Reads data embedded by Next.js App Router's streamed React Server
 * Components payload (`self.__next_f.push([1, "..."])`).
 *
 * The App Router does not publish a `__NEXT_DATA__` object. Instead it streams
 * the page's data as a series of JavaScript string chunks. This module joins
 * those chunks and reads the complete JSON values in the flight rows. It never
 * evaluates the payload.
 */

/** Returns the joined `self.__next_f` payload, or an empty string. */
export function nextFlightPayload(html: string): string {
  const scripts = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  const chunks: string[] = [];
  let script: RegExpExecArray | null;

  while ((script = scripts.exec(html)) !== null) {
    const body = script[1];
    if (!body.includes('__next_f')) continue;

    const push = /self\.__next_f\.push\s*\(/g;
    let call: RegExpExecArray | null;
    while ((call = push.exec(body)) !== null) {
      const raw = balancedValue(body, call.index + call[0].length);
      if (!raw) continue;
      push.lastIndex = call.index + call[0].length + raw.length;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) continue;
        // A push is usually [1, "chunk"]. Metadata-only pushes ([0], [3]) carry
        // no text for us to read.
        for (const part of parsed) {
          if (typeof part === 'string' && part) chunks.push(part);
        }
      } catch {
        // Not a JSON push; leave it for the next call.
      }
    }
  }

  return chunks.join('');
}

/**
 * Extracts complete JSON values from the joined flight payload.
 *
 * Flight rows look like `25:T2cc9,{"type":"next","value":{...}}` and
 * `0:{"P":null,...}`. The row id and tag are prefixes, not JSON, so each row is
 * reduced to the first JSON value it carries. A row that is not pure JSON (a
 * GraphQL query, for example) is skipped without affecting the others.
 */
export function extractNextFlightObjects(html: string): unknown[] {
  const payload = nextFlightPayload(html);
  if (!payload) return [];

  const out: unknown[] = [];
  const lines = payload.split('\n');
  for (const line of lines) {
    if (out.length >= 100) break;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;

    let body = trimmed.replace(/^[0-9a-f]+:/i, '');
    // Flight tag: T<hex>, (row length), or a short text tag such as I/HL.
    body = body.replace(/^[A-Za-z][0-9a-f]*,/, '');

    const start = body.search(/[\[{]/);
    if (start < 0) continue;
    const raw = balancedValue(body, start);
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      // Some flight rows contain JavaScript references such as `$undefined`.
      // The next row, or a nested JSON object on this one, may still be useful.
    }
  }
  return out;
}

/**
 * Returns a complete JSON array/object starting at or after `start`, ignoring
 * brackets inside strings. Returns null when the value is not terminated.
 */
function balancedValue(text: string, start: number): string | null {
  let i = start;
  while (i < text.length && text[i] !== '{' && text[i] !== '[') i++;
  if (i >= text.length) return null;

  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      continue;
    }
    if (c === '{' || c === '[') {
      stack.push(c);
      continue;
    }
    if (c === '}' || c === ']') {
      const open = stack[stack.length - 1];
      if ((c === '}' && open !== '{') || (c === ']' && open !== '[')) return null;
      stack.pop();
      if (!stack.length) return text.slice(i, j + 1);
    }
  }
  return null;
}
