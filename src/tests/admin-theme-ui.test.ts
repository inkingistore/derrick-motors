import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const adminDir = path.join(process.cwd(), 'public', 'admin');
const readAdmin = (file: string) => readFileSync(path.join(adminDir, file), 'utf8');

describe('admin appearance', () => {
  it('applies a cached theme before the stylesheets can paint the wrong mode', () => {
    const html = readAdmin('index.html');
    const bootstrap = readAdmin('theme-init.js');
    expect(html.indexOf('theme-init.js')).toBeGreaterThan(0);
    expect(html.indexOf('theme-init.js')).toBeLessThan(html.indexOf('/admin/admin.css'));
    expect(bootstrap).toContain("'dm-admin-theme'");
    expect(bootstrap).toContain("setAttribute('data-theme'");
    expect(bootstrap).toContain("setAttribute('data-theme-preference'");
  });

  it('ships both palettes with orange as the primary action colour', () => {
    const css = readAdmin('admin.css');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain(':root[data-theme="light"]');
    expect(css).toContain('--bg: #111820');
    expect(css).toContain('--bg-sidebar: #151e28');
    expect(css).toContain('--bg-elev: #1b2632');
    expect(css).toContain('--bg: #f4f6f8');
    expect(css).toContain('--bg-sidebar: #ffffff');
    expect(css).toContain('--border: #e2e8f0');
    expect(css).toContain('--primary: #f77f00');
    expect(css).not.toContain('--primary: #d62828');
    expect(css).toContain('--wa-green: #25d366');
    expect(css).toContain('--wa-green: #128c7e');
  });

  it('offers the same accessible theme controls in the header and account settings', () => {
    const html = readAdmin('index.html');
    expect(html).toContain('id="themeBtn"');
    expect(html).toContain('id="themeMenu"');
    expect(html).toContain('id="appearancePanel"');
    expect(html).toContain('id="appearanceThemeOptions"');
    expect(html).toContain('id="themePreferenceStatus"');
    expect((html.match(/data-theme-choice="light"/g) || []).length).toBeGreaterThanOrEqual(2);
    expect((html.match(/data-theme-choice="dark"/g) || []).length).toBeGreaterThanOrEqual(2);
    expect((html.match(/data-theme-choice="system"/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('aria-live="polite"');
  });

  it('persists themes through the account preference API and follows system changes', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain("api('/api/admin/preferences'");
    expect(js).toContain("root.setAttribute('data-theme'");
    expect(js).toContain("root.setAttribute('data-theme-preference'");
    expect(js).toContain("matchMedia('(prefers-color-scheme: dark)')");
    expect(js).toContain('syncThemeFromSession');
    expect(js).toContain('dm-admin-theme');
  });

  it('renders WhatsApp conversations and message bubbles without losing the selected composer', () => {
    const js = readAdmin('admin.js');
    const css = readAdmin('admin.css');
    expect(js).toContain('wa-conversation');
    expect(js).toContain('wa-bubble ${outbound');
    expect(js).toContain('whatsAppDeliveryMeta');
    expect(js).toContain('if (selectedWhatsAppConversation) enableWhatsAppComposer();');
    expect(js).toContain('const msgData = await api(`/api/whatsapp/conversations/${id}/messages`)');
    expect(js).toContain('selectStoredOrFirstWhatsAppConversation');
    expect(js).toContain("const WA_SELECTED_CONVERSATION_KEY = 'waSelectedConversation'");
    expect(js).toContain('markRead: false');
    expect(css).toContain('.wa-bubble.outbound');
    expect(css).toContain('.wa-conversation.is-selected');
    expect(css).toContain('--wa-bubble-out');
  });
});
