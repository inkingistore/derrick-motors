/**
 * Derrick Motors — WhatsApp Desktop UI Prototype
 * ------------------------------------------------
 * Standalone mock prototype only.
 * - No Supabase / Meta / CRM / AI API calls
 * - No production app files touched
 * - All data is local in-memory mock data
 */

const EMPLOYEES = [
  { id: 'emp-1', name: 'Claudine Uwase', short: 'Claudine' },
  { id: 'emp-2', name: 'Eric Nshuti', short: 'Eric' },
  { id: 'emp-3', name: 'Sandrine I.', short: 'Sandrine' },
  { id: 'emp-4', name: 'Patrick Habimana', short: 'Patrick' },
];

const CURRENT_USER = { id: 'emp-1', name: 'Claudine Uwase', short: 'Claudine' };

const now = new Date();
const min = (n) => new Date(now.getTime() - n * 60000).toISOString();
const hr = (n) => new Date(now.getTime() - n * 3600000).toISOString();
const day = (n, h = 10, m = 15) => {
  const d = new Date(now);
  d.setDate(d.getDate() - n);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

function id() {
  return 'm_' + Math.random().toString(36).slice(2, 10);
}

const conversations = [
  {
    id: 'c1',
    name: 'Jean Mugisha',
    phone: '+250 788 123 456',
    avatar: 'JM',
    avatarClass: 'av-1',
    assignedTo: 'emp-1',
    handling: 'ai',
    unread: 2,
    windowOpen: true,
    leadSource: 'whatsapp',
    customerStatus: 'qualified',
    interestedVehicle: 'BYD Atto 3 (2024)',
    labels: ['Hot lead', 'EV', 'Kigali'],
    linkedCustomerId: 'CUS-1042',
    lastChangedBy: 'system',
    notes: [
      { by: 'Claudine Uwase', at: hr(5), text: 'Customer asked about financing options. Prefers monthly payment under 450,000 RWF.' },
      { by: 'Eric Nshuti', at: day(2, 14, 30), text: 'Visited showroom last month for BYD Dolphin test look. Serious buyer.' },
    ],
    messages: [
      { id: id(), dir: 'in', type: 'text', at: day(2, 9, 12), text: 'Muraho, ndashaka kumenya ibiciro bya BYD Atto 3.', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(2, 9, 13), sender: 'AI Assistant', text: 'Muraho neza! Murakaza neza kuri Derrick Motors. BYD Atto 3 iboneka kandi ni imwe mu modoka zacu zigezweho z’amashanyarazi. Ushaka ko nkubwira ibiciro n’amakuru yihariye?', status: 'read' },
      { id: id(), dir: 'in', type: 'text', at: day(2, 9, 15), text: 'Yego please. Ndetse n’igihe ishobora kugenda kuri charge imwe?', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(2, 9, 16), sender: 'AI Assistant', text: 'BYD Atto 3 ishobora kugenda hafi ya 420 km kuri charge imwe (bitewe n’uko uyitwaye). Ifite battery ya 60.48 kWh, fast charging, na warranty nziza. Wifuza ko tugutegurira test drive?', status: 'read' },
      { id: id(), dir: 'in', type: 'image', at: day(1, 16, 40), text: 'Nabonye iyi foto kuri page yanyu. Iyi iracyahari?', status: 'received', media: { kind: 'image', label: 'BYD Atto 3 — Kigali showroom', caption: 'Nabonye iyi foto kuri page yanyu. Iyi iracyahari?' } },
      { id: id(), dir: 'out', type: 'text', at: day(1, 16, 42), sender: 'Claudine Uwase', text: 'Yego irahari rwose. Iyi ni Atto 3 iri muri showroom i Kigali. Ushobora kuyisura uyu munsi cyangwa ejo kuva saa cyenda.', status: 'read' },
      { id: id(), dir: 'in', type: 'voice', at: hr(2), text: '', status: 'received', voice: { duration: 18, bars: [2,5,9,6,10,8,12,7,5,9,11,7,4,8,10,6,9,5,7,4,6,8,5,3,6,4,2] } },
      { id: id(), dir: 'in', type: 'text', at: min(18), text: 'Murakoze. Niba nabona financing plan, byaba byiza.', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: min(17), sender: 'AI Assistant', text: 'Nibyo rwose. Dufite uburyo butandukanye bwo kwishyura buhoro buhoro. Nshobora kukubaza bike kugira ngo mbone plan ikubereye: amafaranga ushobora gutanga mbere angana ate, kandi ushaka kwishyura mu mezi angahe?', status: 'delivered' },
    ]
  },
  {
    id: 'c2',
    name: 'Aline Uwera',
    phone: '+250 722 456 789',
    avatar: 'AU',
    avatarClass: 'av-6',
    assignedTo: 'emp-1',
    handling: 'human',
    unread: 0,
    windowOpen: true,
    leadSource: 'website',
    customerStatus: 'negotiating',
    interestedVehicle: 'Toyota RAV4 Hybrid (2022)',
    labels: ['Hybrid', 'Trade-in'],
    linkedCustomerId: 'CUS-0998',
    lastChangedBy: 'Claudine Uwase',
    notes: [
      { by: 'Claudine Uwase', at: hr(1), text: 'Wants trade-in valuation for old Corolla 2015. Waiting for manager confirmation.' }
    ],
    messages: [
      { id: id(), dir: 'in', type: 'text', at: day(1, 11, 5), text: 'Hello, is the RAV4 Hybrid still available?', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(1, 11, 8), sender: 'Claudine Uwase', text: 'Hello Aline, yes it is available. Would you like to see it today?', status: 'read' },
      { id: id(), dir: 'in', type: 'text', at: day(1, 11, 20), text: 'Yes. Also can I trade in my old Corolla?', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(1, 11, 24), sender: 'Claudine Uwase', text: 'Yes, trade-in is possible. Please share the model year, mileage, and a few photos so we can estimate.', status: 'read' },
      { id: id(), dir: 'in', type: 'document', at: hr(3), text: 'I attached the car details.', status: 'received', document: { name: 'Corolla-2015-inspection.pdf', size: '1.2 MB', type: 'PDF' } },
      { id: id(), dir: 'out', type: 'text', at: hr(2), sender: 'Claudine Uwase', text: 'Received, thank you. I’m reviewing this with our valuation team and I’ll get back to you shortly.', status: 'read' }
    ]
  },
  {
    id: 'c3',
    name: 'Eric Niyonzima',
    phone: '+250 733 987 654',
    avatar: 'EN',
    avatarClass: 'av-3',
    assignedTo: 'emp-2',
    handling: 'ai',
    unread: 1,
    windowOpen: true,
    leadSource: 'facebook',
    customerStatus: 'new',
    interestedVehicle: 'Hyundai Tucson (2021)',
    labels: ['SUV', 'Facebook ad'],
    linkedCustomerId: 'CUS-1107',
    lastChangedBy: 'system',
    notes: [],
    messages: [
      { id: id(), dir: 'in', type: 'text', at: min(50), text: 'Hi, how much is the Tucson?', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: min(49), sender: 'AI Assistant', text: 'Hello! Thanks for contacting Derrick Motors. The Hyundai Tucson 2021 price depends on the exact unit and condition. I can connect you with our sales team for the exact offer. Do you prefer petrol or hybrid?', status: 'read' },
      { id: id(), dir: 'in', type: 'text', at: min(35), text: 'Petrol is fine. Can I come tomorrow?', status: 'received' }
    ]
  },
  {
    id: 'c4',
    name: 'Marie Claire',
    phone: '+250 791 555 222',
    avatar: 'MC',
    avatarClass: 'av-7',
    assignedTo: 'emp-3',
    handling: 'human',
    unread: 0,
    windowOpen: false,
    leadSource: 'walk_in',
    customerStatus: 'test_drive',
    interestedVehicle: 'Volkswagen ID.4',
    labels: ['Test drive', 'Corporate'],
    linkedCustomerId: 'CUS-0881',
    lastChangedBy: 'Sandrine I.',
    notes: [
      { by: 'Sandrine I.', at: day(3, 9, 0), text: 'Test drive booked for Saturday 10:00 AM. Confirmed by phone.' }
    ],
    messages: [
      { id: id(), dir: 'in', type: 'text', at: day(3, 8, 44), text: 'Good morning, I want to test drive the ID.4.', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(3, 8, 50), sender: 'Sandrine I.', text: 'Good morning Marie Claire. We can schedule that for Saturday at 10:00 AM. Does that work?', status: 'read' },
      { id: id(), dir: 'in', type: 'text', at: day(3, 8, 55), text: 'Yes, that works perfectly.', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(3, 8, 56), sender: 'Sandrine I.', text: 'Great — your test drive is booked. Please bring your ID. We’ll be ready for you.', status: 'read' }
    ]
  },
  {
    id: 'c5',
    name: 'Patrick Habimana',
    phone: '+250 785 000 111',
    avatar: 'PH',
    avatarClass: 'av-4',
    assignedTo: 'emp-4',
    handling: 'ai',
    unread: 0,
    windowOpen: true,
    leadSource: 'referral',
    customerStatus: 'new',
    interestedVehicle: 'Suzuki Swift (2020)',
    labels: ['Budget'],
    linkedCustomerId: '',
    lastChangedBy: 'system',
    notes: [],
    messages: [
      { id: id(), dir: 'in', type: 'text', at: day(4, 13, 10), text: 'Do you have a small car under 12M?', status: 'received' },
      { id: id(), dir: 'out', type: 'text', at: day(4, 13, 11), sender: 'AI Assistant', text: 'Hello Patrick! Yes, we can check available options under 12M RWF. Do you prefer automatic or manual?', status: 'read' },
      { id: id(), dir: 'in', type: 'text', at: day(4, 13, 13), text: 'Automatic please.', status: 'received' }
    ]
  },
  {
    id: 'c6',
    name: 'Diane Mukamana',
    phone: '+250 726 333 888',
    avatar: 'DMK',
    avatarClass: 'av-2',
    assignedTo: 'emp-1',
    handling: 'human',
    unread: 0,
    windowOpen: true,
    leadSource: 'whatsapp',
    customerStatus: 'won',
    interestedVehicle: 'BYD Dolphin',
    labels: ['Delivered', 'Happy customer'],
    linkedCustomerId: 'CUS-0740',
    lastChangedBy: 'Claudine Uwase',
    notes: [
      { by: 'Claudine Uwase', at: day(5, 17, 0), text: 'Vehicle delivered. Follow up after one week for satisfaction check.' }
    ],
    messages: [
      { id: id(), dir: 'out', type: 'text', at: day(5, 16, 0), sender: 'Claudine Uwase', text: 'Good afternoon Diane, your BYD Dolphin is ready for delivery. Congratulations!', status: 'read' },
      { id: id(), dir: 'in', type: 'text', at: day(5, 16, 5), text: 'Thank you so much! I’m on my way.', status: 'received' },
      { id: id(), dir: 'out', type: 'document', at: day(5, 16, 10), sender: 'Claudine Uwase', text: 'Delivery checklist attached.', status: 'read', document: { name: 'BYD-Dolphin-delivery-checklist.pdf', size: '860 KB', type: 'PDF' } }
    ]
  },
  {
    id: 'c7',
    name: 'Samuel K.',
    phone: '+250 789 444 000',
    avatar: 'SK',
    avatarClass: 'av-8',
    assignedTo: 'emp-2',
    handling: 'ai',
    unread: 1,
    windowOpen: true,
    leadSource: 'website',
    customerStatus: 'new',
    interestedVehicle: 'Mercedes-Benz C200',
    labels: ['Premium'],
    linkedCustomerId: 'CUS-1112',
    lastChangedBy: 'system',
    notes: [],
    messages: [
      { id: id(), dir: 'in', type: 'text', at: min(8), text: 'Do you offer warranty on used cars?', status: 'received' }
    ]
  }
];
/* ---------- State ---------- */
let activeConversationId = conversations[0].id;
let activeFilter = 'all';
let searchQuery = '';
let replyToId = null;
let detailsOpen = true;

const els = {
  conversationList: document.getElementById('conversationList'),
  messages: document.getElementById('messages'),
  searchInput: document.getElementById('searchInput'),
  messageInput: document.getElementById('messageInput'),
  sendBtn: document.getElementById('sendBtn'),
  emojiBtn: document.getElementById('emojiBtn'),
  emojiPicker: document.getElementById('emojiPicker'),
  emojiGrid: document.getElementById('emojiGrid'),
  attachBtn: document.getElementById('attachBtn'),
  attachMenu: document.getElementById('attachMenu'),
  voiceBtn: document.getElementById('voiceBtn'),
  replyPreview: document.getElementById('replyPreview'),
  replyPreviewName: document.getElementById('replyPreviewName'),
  replyPreviewText: document.getElementById('replyPreviewText'),
  cancelReply: document.getElementById('cancelReply'),
  chatName: document.getElementById('chatName'),
  chatSubline: document.getElementById('chatSubline'),
  chatAvatar: document.getElementById('chatAvatar'),
  chatAvatarText: document.getElementById('chatAvatarText'),
  chatHandlingBadge: document.getElementById('chatHandlingBadge'),
  chatBanner: document.getElementById('chatBanner'),
  chatBannerText: document.getElementById('chatBannerText'),
  windowPill: document.getElementById('windowPill'),
  windowPillText: document.getElementById('windowPillText'),
  detailsPanel: document.getElementById('detailsPanel'),
  detailAvatar: document.getElementById('detailAvatar'),
  detailAvatarText: document.getElementById('detailAvatarText'),
  detailName: document.getElementById('detailName'),
  detailPhone: document.getElementById('detailPhone'),
  detailAssigned: document.getElementById('detailAssigned'),
  detailLeadSource: document.getElementById('detailLeadSource'),
  detailStatus: document.getElementById('detailStatus'),
  detailVehicle: document.getElementById('detailVehicle'),
  detailLabels: document.getElementById('detailLabels'),
  newLabelInput: document.getElementById('newLabelInput'),
  addLabelBtn: document.getElementById('addLabelBtn'),
  handlingSwitch: document.getElementById('handlingSwitch'),
  handlingTitle: document.getElementById('handlingTitle'),
  handlingDesc: document.getElementById('handlingDesc'),
  handlingMeta: document.getElementById('handlingMeta'),
  takeoverBtn: document.getElementById('takeoverBtn'),
  resumeAiBtn: document.getElementById('resumeAiBtn'),
  notesList: document.getElementById('notesList'),
  notesCount: document.getElementById('notesCount'),
  noteInput: document.getElementById('noteInput'),
  saveNoteBtn: document.getElementById('saveNoteBtn'),
  openCustomerRecordBtn: document.getElementById('openCustomerRecordBtn'),
  toast: document.getElementById('toast'),
  railUnread: document.getElementById('railUnread'),
  workspace: document.getElementById('workspace'),
};

function activeConv() {
  return conversations.find(c => c.id === activeConversationId) || conversations[0];
}

function getEmployee(id) { return EMPLOYEES.find(e => e.id === id); }
function getEmployeeName(id) { return getEmployee(id)?.name || 'Unassigned'; }

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTime(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtDay(iso) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const same = (a,b) => a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
  if (same(d, today)) return 'Today';
  if (same(d, y)) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
}

function fmtListTime(iso) {
  const d = new Date(iso);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  if (same) return fmtTime(iso);
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}

function fmtRelative(iso) {
  const d = new Date(iso);
  return d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0,2).map(p => p[0]).join('').toUpperCase();
}

function lastMessage(conv) {
  return conv.messages[conv.messages.length - 1];
}

function previewText(msg) {
  if (!msg) return 'No messages yet';
  if (msg.type === 'image') return '📷 Photo';
  if (msg.type === 'document') return `📄 ${msg.document?.name || 'Document'}`;
  if (msg.type === 'voice') return '🎤 Voice message';
  return msg.text || 'Message';
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

/* ---------- Filters / list ---------- */
function filteredConversations() {
  const q = searchQuery.trim().toLowerCase();
  return conversations
    .filter(c => {
      if (activeFilter === 'unread' && !c.unread) return false;
      if (activeFilter === 'assigned' && c.assignedTo !== CURRENT_USER.id) return false;
      if (activeFilter === 'ai' && c.handling !== 'ai') return false;
      if (activeFilter === 'human' && c.handling !== 'human') return false;
      if (q) {
        const hay = `${c.name} ${c.phone} ${previewText(lastMessage(c))} ${(c.labels||[]).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a,b) => new Date(lastMessage(b)?.at || 0) - new Date(lastMessage(a)?.at || 0));
}

function renderConversationList() {
  const items = filteredConversations();
  const totalUnread = conversations.reduce((s,c) => s + (c.unread || 0), 0);
  els.railUnread.textContent = String(totalUnread);
  els.railUnread.dataset.count = String(totalUnread);
  els.railUnread.style.display = totalUnread ? '' : 'none';

  if (!items.length) {
    els.conversationList.innerHTML = `
      <div class="empty-list">
        <strong>No conversations found</strong>
        <span>Try a different search or filter.</span>
      </div>`;
    return;
  }

  els.conversationList.innerHTML = items.map(c => {
    const last = lastMessage(c);
    const preview = previewText(last);
    const time = last ? fmtListTime(last.at) : '';
    const selected = c.id === activeConversationId;
    const unread = c.unread > 0;
    const outgoing = last?.dir === 'out';
    const tick = outgoing ? renderTicks(last.status) : '';
    return `
      <button class="conv-item ${selected ? 'is-selected' : ''} ${unread ? 'is-unread' : ''}" data-conv-id="${c.id}" role="option" aria-selected="${selected}">
        <div class="avatar ${c.avatarClass}"><span>${escapeHtml(c.avatar || initials(c.name))}</span></div>
        <div class="conv-main">
          <div class="conv-top">
            <span class="conv-name">${escapeHtml(c.name)}</span>
            <span class="conv-time">${escapeHtml(time)}</span>
          </div>
          <div class="conv-bottom">
            <span class="conv-preview">
              ${outgoing ? `<span class="conv-preview-icon ${last.status === 'read' ? 'read' : ''}">${tick}</span>` : ''}
              <span>${escapeHtml(preview)}</span>
            </span>
            <span class="conv-meta">
              <span class="mode-dot ${c.handling === 'ai' ? 'ai' : 'human'}" title="${c.handling === 'ai' ? 'AI handling' : 'Human handling'}"></span>
              ${unread ? `<span class="unread-badge">${c.unread}</span>` : ''}
            </span>
          </div>
        </div>
      </button>`;
  }).join('');
}

function renderTicks(status) {
  if (status === 'sent') return '<svg viewBox="0 0 18 11" width="16" height="11" fill="none" stroke="currentColor" stroke-width="1.2"><path d="m1 5.5 3.2 3.2L11 2"/></svg>';
  if (status === 'delivered') return '<svg viewBox="0 0 18 11" width="16" height="11" fill="none" stroke="currentColor" stroke-width="1.2"><path d="m1 5.5 3.2 3.2L11 2M6.5 5.5 9.7 8.7 16.5 2"/></svg>';
  if (status === 'read') return '<svg viewBox="0 0 18 11" width="16" height="11" fill="none" stroke="currentColor" stroke-width="1.2"><path d="m1 5.5 3.2 3.2L11 2M6.5 5.5 9.7 8.7 16.5 2"/></svg>';
  return '';
}
/* ---------- Messages ---------- */
function renderMessages() {
  const conv = activeConv();
  const msgs = conv.messages;
  let html = '';
  let lastDay = '';
  let lastDir = '';
  let lastTime = 0;

  msgs.forEach((m, i) => {
    const dayLabel = fmtDay(m.at);
    if (dayLabel !== lastDay) {
      html += `<div class="day-separator">${escapeHtml(dayLabel)}</div>`;
      lastDay = dayLabel;
      lastDir = '';
    }
    const t = new Date(m.at).getTime();
    const grouped = m.dir === lastDir && (t - lastTime) < 5 * 60 * 1000;
    lastDir = m.dir;
    lastTime = t;

    const isOut = m.dir === 'out';
    const reply = m.replyTo ? conv.messages.find(x => x.id === m.replyTo) : null;
    const replyHtml = reply ? `
      <div class="bubble-reply">
        <strong>${escapeHtml(reply.dir === 'out' ? (reply.sender || 'Derrick Motors') : conv.name)}</strong>
        <span>${escapeHtml(previewText(reply))}</span>
      </div>` : '';

    let content = '';
    if (m.type === 'image') {
      content = `
        <div class="bubble-media">
          ${renderImagePlaceholder(m.media?.label || 'Shared image')}
        </div>
        ${m.text ? `<div class="bubble-text media-caption">${escapeHtml(m.text)}</div>` : ''}`;
    } else if (m.type === 'document') {
      const doc = m.document || { name: 'document.pdf', size: 'PDF', type: 'PDF' };
      content = `
        <div class="doc-card">
          <div class="doc-icon">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8" stroke-linecap="round"/></svg>
          </div>
          <div class="doc-meta">
            <span class="doc-name">${escapeHtml(doc.name)}</span>
            <span class="doc-sub">${escapeHtml(doc.type || 'Document')} · ${escapeHtml(doc.size || '')}</span>
          </div>
          <button class="doc-action" data-doc-action="${escapeHtml(m.id)}" title="Preview (mock)" aria-label="Preview document">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 9 6 6 6-6" stroke-linecap="round"/></svg>
          </button>
        </div>
        ${m.text ? `<div class="bubble-text">${escapeHtml(m.text)}</div>` : ''}`;
    } else if (m.type === 'voice') {
      content = renderVoice(m);
    } else {
      content = `<div class="bubble-text">${escapeHtml(m.text)}</div>`;
    }

    const sender = isOut && !grouped ? `<div class="bubble-sender">${escapeHtml(m.sender || 'Derrick Motors')}</div>` : '';
    const meta = `
      <span class="bubble-meta">
        <span>${fmtTime(m.at)}</span>
        ${isOut ? `<span class="ticks ${m.status === 'read' ? 'read' : ''}" aria-label="${escapeHtml(m.status || 'sent')}">${renderTicks(m.status || 'sent')}</span>` : ''}
      </span>`;

    html += `
      <div class="msg-row ${isOut ? 'out' : 'in'} ${grouped ? 'grouped' : ''}">
        <div class="bubble ${grouped ? '' : 'tail'}" data-msg-id="${m.id}">
          <div class="msg-actions">
            <button class="msg-action-btn" data-reply-id="${m.id}" aria-label="Reply to message" title="Reply">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 17l-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
          ${sender}
          ${replyHtml}
          ${content}
          ${meta}
        </div>
      </div>`;
  });

  els.messages.innerHTML = html || `<div class="empty-list"><strong>No messages yet</strong><span>Start the conversation with a mock message.</span></div>`;
  els.messages.scrollTop = els.messages.scrollHeight;
}

function renderImagePlaceholder(label) {
  const safe = escapeHtml(label);
  return `
  <svg viewBox="0 0 320 200" width="320" height="200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${safe}">
    <defs>
      <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#2c5f72"/>
        <stop offset="100%" stop-color="#153845"/>
      </linearGradient>
      <linearGradient id="g2" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#8fc6d8" stop-opacity=".25"/>
        <stop offset="100%" stop-color="#8fc6d8" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect width="320" height="200" fill="url(#g1)"/>
    <rect width="320" height="200" fill="url(#g2)"/>
    <ellipse cx="250" cy="42" rx="34" ry="16" fill="#d7eef6" opacity=".18"/>
    <path d="M0 150 L70 95 L125 132 L185 78 L255 128 L320 98 V200 H0 Z" fill="#0f2a33" opacity=".65"/>
    <path d="M0 200 L0 162 L58 128 L110 158 L170 118 L235 156 L320 132 V200 Z" fill="#0a1f27" opacity=".75"/>
    <rect x="118" y="122" rx="4" ry="4" width="92" height="28" fill="#d7e6ea" opacity=".18"/>
    <rect x="126" y="128" rx="3" ry="3" width="32" height="16" fill="#d7eef6" opacity=".16"/>
    <circle cx="138" cy="154" r="8" fill="#d7eef6" opacity=".22"/>
    <circle cx="192" cy="154" r="8" fill="#d7eef6" opacity=".22"/>
    <text x="16" y="184" font-family="Manrope,Arial,sans-serif" font-size="11" fill="#d7eef6" opacity=".9">${safe}</text>
  </svg>`;
}

function renderVoice(m) {
  const v = m.voice || { duration: 12, bars: [3,6,9,5,8,10,6,4,7,9,5,8,6,4,7,5,3] };
  const bars = (v.bars || []).map((h, i) => `<span class="voice-bar ${i < 10 ? 'played' : ''}" style="height:${Math.max(4, h*2)}px"></span>`).join('');
  const dur = formatDur(v.duration || 0);
  return `
    <div class="voice-card" data-voice-id="${escapeHtml(m.id)}">
      <button class="voice-play" data-voice-play="${escapeHtml(m.id)}" aria-label="Play voice message">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M8 5l11 7-11 7z"/></svg>
      </button>
      <div class="voice-wave" aria-hidden="true">${bars}</div>
      <span class="voice-dur" data-voice-dur="${escapeHtml(m.id)}">${dur}</span>
    </div>`;
}

function formatDur(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2,'0')}`;
}
/* ---------- Details panel ---------- */
function renderDetails() {
  const conv = activeConv();
  els.detailAvatar.className = `profile-avatar avatar ${conv.avatarClass}`;
  els.detailAvatarText.textContent = conv.avatar || initials(conv.name);
  els.detailName.textContent = conv.name;
  els.detailPhone.textContent = conv.phone;

  // assigned
  els.detailAssigned.innerHTML = EMPLOYEES.map(e =>
    `<option value="${e.id}" ${conv.assignedTo === e.id ? 'selected' : ''}>${escapeHtml(e.name)}${e.id === CURRENT_USER.id ? ' (You)' : ''}</option>`
  ).join('') + `<option value="" ${!conv.assignedTo ? 'selected' : ''}>Unassigned</option>`;

  els.detailLeadSource.value = conv.leadSource || 'unknown';
  els.detailStatus.value = conv.customerStatus || 'new';
  els.detailVehicle.value = conv.interestedVehicle || '';

  renderLabels();
  renderHandling();
  renderNotes();

  const hasLinked = Boolean(conv.linkedCustomerId);
  els.openCustomerRecordBtn.disabled = !hasLinked;
  els.openCustomerRecordBtn.title = hasLinked ? `Open ${conv.linkedCustomerId} (mock)` : 'No linked customer record';
}

function renderLabels() {
  const conv = activeConv();
  const labels = conv.labels || [];
  els.detailLabels.innerHTML = labels.length ? labels.map((l, i) => `
    <span class="label-chip">
      <span>${escapeHtml(l)}</span>
      <button class="label-remove" data-remove-label="${i}" aria-label="Remove label ${escapeHtml(l)}">×</button>
    </span>`).join('') : `<span class="muted small">No labels yet.</span>`;
}

function renderHandling() {
  const conv = activeConv();
  const isAi = conv.handling === 'ai';
  els.handlingSwitch.setAttribute('aria-checked', String(isAi));
  els.handlingTitle.textContent = isAi ? 'AI handling' : 'Human handling';
  els.handlingDesc.textContent = isAi
    ? 'AI can respond automatically. A staff member can take over at any time.'
    : 'A staff member is handling this conversation. AI auto-replies are paused.';
  els.handlingMeta.textContent = `Last changed by ${conv.lastChangedBy || 'system'} · mock`;

  els.chatHandlingBadge.textContent = isAi ? 'AI handling' : 'Human handling';
  els.chatHandlingBadge.className = `handling-badge ${isAi ? 'ai' : 'human'}`;
  els.chatBanner.className = `chat-banner ${isAi ? 'ai' : 'human'}`;
  els.chatBannerText.textContent = isAi
    ? 'AI is handling this conversation. Take over when a human response is needed.'
    : 'Human handling is active. AI auto-replies are paused for this conversation.';

  els.windowPill.className = `header-pill ${conv.windowOpen ? '' : 'is-closed'}`;
  els.windowPillText.textContent = conv.windowOpen ? '24h window open' : '24h window closed';
}

function renderNotes() {
  const conv = activeConv();
  const notes = conv.notes || [];
  els.notesCount.textContent = `${notes.length} note${notes.length === 1 ? '' : 's'}`;
  els.notesList.innerHTML = notes.length ? notes.slice().reverse().map(n => `
    <div class="note-item">
      <div class="note-meta">
        <strong>${escapeHtml(n.by)}</strong>
        <span>${escapeHtml(fmtRelative(n.at))}</span>
      </div>
      <p class="note-text">${escapeHtml(n.text)}</p>
    </div>`).join('') : `<div class="muted small">No internal notes yet.</div>`;
}

/* ---------- Header ---------- */
function renderChatHeader() {
  const conv = activeConv();
  els.chatName.textContent = conv.name;
  els.chatSubline.textContent = `${conv.phone} · ${conv.windowOpen ? 'service window open' : 'window closed (template needed)'}`;
  els.chatAvatar.className = `avatar ${conv.avatarClass}`;
  els.chatAvatarText.textContent = conv.avatar || initials(conv.name);
  renderHandling();
}

/* ---------- Actions ---------- */
function selectConversation(convId) {
  activeConversationId = convId;
  const conv = activeConv();
  conv.unread = 0;
  replyToId = null;
  renderReplyPreview();
  renderConversationList();
  renderChatHeader();
  renderMessages();
  renderDetails();
  document.querySelector('.workspace').classList.add('mobile-chat');
  document.querySelector('.workspace').classList.remove('mobile-details');
}

function setFilter(filter) {
  activeFilter = filter;
  document.querySelectorAll('.filter-pill').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.filter === filter);
  });
  renderConversationList();
}

function sendCurrentMessage() {
  const conv = activeConv();
  const text = els.messageInput.value.trim();
  if (!text) return;
  const msg = {
    id: id(),
    dir: 'out',
    type: 'text',
    at: new Date().toISOString(),
    sender: CURRENT_USER.name,
    text,
    status: 'sent',
    replyTo: replyToId || undefined,
  };
  conv.messages.push(msg);
  conv.unread = 0;
  // if human sends, keep human handling (realistic)
  if (conv.handling === 'ai') {
    // don't auto-switch in prototype; just send
  }
  els.messageInput.value = '';
  autosizeComposer();
  replyToId = null;
  renderReplyPreview();
  renderConversationList();
  renderMessages();
  showToast('Mock message sent locally.');

  // simulate delivery/read progression
  setTimeout(() => { msg.status = 'delivered'; renderMessages(); renderConversationList(); }, 700);
  setTimeout(() => { msg.status = 'read'; renderMessages(); renderConversationList(); }, 1800);
}

function addMockAttachment(kind) {
  const conv = activeConv();
  if (kind === 'image') {
    conv.messages.push({
      id: id(), dir: 'out', type: 'image', at: new Date().toISOString(), sender: CURRENT_USER.name,
      text: 'Sample vehicle photo (mock).', status: 'sent',
      media: { kind: 'image', label: 'Derrick Motors vehicle photo' }
    });
  } else if (kind === 'document') {
    conv.messages.push({
      id: id(), dir: 'out', type: 'document', at: new Date().toISOString(), sender: CURRENT_USER.name,
      text: '', status: 'sent',
      document: { name: 'Quotation-BYD-Atto-3.pdf', size: '420 KB', type: 'PDF' }
    });
  } else if (kind === 'contact') {
    conv.messages.push({
      id: id(), dir: 'out', type: 'text', at: new Date().toISOString(), sender: CURRENT_USER.name,
      text: `Customer card (mock): ${conv.name} · ${conv.phone} · ${conv.interestedVehicle || 'No vehicle selected'}`, status: 'sent'
    });
  }
  renderMessages();
  renderConversationList();
  showToast('Mock attachment added locally.');
}

function addMockVoice() {
  const conv = activeConv();
  conv.messages.push({
    id: id(), dir: 'out', type: 'voice', at: new Date().toISOString(), sender: CURRENT_USER.name,
    status: 'sent',
    voice: { duration: 7, bars: [2,4,6,9,7,10,8,5,7,9,6,4,8,6,3,5,4,2] }
  });
  renderMessages();
  renderConversationList();
  showToast('Mock voice note added locally.');
}

function setReply(msgId) {
  replyToId = msgId;
  renderReplyPreview();
  els.messageInput.focus();
}
function renderReplyPreview() {
  const conv = activeConv();
  const msg = conv.messages.find(m => m.id === replyToId);
  if (!msg) {
    els.replyPreview.hidden = true;
    return;
  }
  els.replyPreview.hidden = false;
  els.replyPreviewName.textContent = msg.dir === 'out' ? (msg.sender || 'Derrick Motors') : conv.name;
  els.replyPreviewText.textContent = previewText(msg);
}

function autosizeComposer() {
  els.messageInput.style.height = 'auto';
  els.messageInput.style.height = Math.min(160, els.messageInput.scrollHeight) + 'px';
}

function setHandling(mode) {
  const conv = activeConv();
  conv.handling = mode;
  conv.lastChangedBy = CURRENT_USER.name;
  renderHandling();
  renderConversationList();
  renderDetails();
  showToast(mode === 'ai' ? 'AI handling resumed (mock).' : 'Human takeover active (mock).');
}

function saveNote() {
  const conv = activeConv();
  const text = els.noteInput.value.trim();
  if (!text) return;
  conv.notes.push({ by: CURRENT_USER.name, at: new Date().toISOString(), text });
  els.noteInput.value = '';
  renderNotes();
  showToast('Internal note saved locally.');
}

function addLabel() {
  const conv = activeConv();
  const value = els.newLabelInput.value.trim();
  if (!value) return;
  conv.labels = conv.labels || [];
  if (!conv.labels.some(l => l.toLowerCase() === value.toLowerCase())) {
    conv.labels.push(value);
  }
  els.newLabelInput.value = '';
  renderLabels();
}

function removeLabel(index) {
  const conv = activeConv();
  conv.labels.splice(index, 1);
  renderLabels();
}
/* ---------- Events ---------- */
function bindEvents() {
  els.conversationList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-conv-id]');
    if (btn) selectConversation(btn.dataset.convId);
  });

  document.querySelectorAll('.filter-pill').forEach(btn => {
    btn.addEventListener('click', () => setFilter(btn.dataset.filter));
  });

  els.searchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderConversationList();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== els.searchInput && document.activeElement !== els.messageInput && document.activeElement !== els.noteInput && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA' && !document.activeElement?.isContentEditable) {
      e.preventDefault();
      els.searchInput.focus();
    }
    if (e.key === 'Escape') {
      els.emojiPicker.hidden = true;
      els.attachMenu.hidden = true;
      els.emojiBtn.setAttribute('aria-expanded', 'false');
      els.attachBtn.setAttribute('aria-expanded', 'false');
    }
  });

  els.sendBtn.addEventListener('click', sendCurrentMessage);
  els.messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendCurrentMessage();
    }
  });
  els.messageInput.addEventListener('input', autosizeComposer);

  // Emoji
  const emojis = ['😀','😁','😂','😊','😍','🙏','👍','👏','🔥','🎉','❤️','✅','👋','🤝','🚗','⚡','💬','📄','📷','🎤','😄','🤔','👌','💚','🕒','📍','💰','🔋','✨','🙌','🙂','📞'];
  els.emojiGrid.innerHTML = emojis.map(em => `<button class="emoji-btn" type="button" data-emoji="${em}">${em}</button>`).join('');
  els.emojiBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = els.emojiPicker.hidden;
    els.emojiPicker.hidden = !open;
    els.attachMenu.hidden = true;
    els.emojiBtn.setAttribute('aria-expanded', String(open));
    els.attachBtn.setAttribute('aria-expanded', 'false');
  });
  els.emojiGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-emoji]');
    if (!btn) return;
    const emoji = btn.dataset.emoji;
    const start = els.messageInput.selectionStart || els.messageInput.value.length;
    const end = els.messageInput.selectionEnd || els.messageInput.value.length;
    const v = els.messageInput.value;
    els.messageInput.value = v.slice(0,start) + emoji + v.slice(end);
    els.messageInput.focus();
    els.messageInput.selectionStart = els.messageInput.selectionEnd = start + emoji.length;
    autosizeComposer();
  });

  // Attach
  els.attachBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = els.attachMenu.hidden;
    els.attachMenu.hidden = !open;
    els.emojiPicker.hidden = true;
    els.attachBtn.setAttribute('aria-expanded', String(open));
    els.emojiBtn.setAttribute('aria-expanded', 'false');
  });
  els.attachMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-attach]');
    if (!btn) return;
    addMockAttachment(btn.dataset.attach);
    els.attachMenu.hidden = true;
    els.attachBtn.setAttribute('aria-expanded', 'false');
  });

  els.voiceBtn.addEventListener('click', addMockVoice);

  // reply
  els.messages.addEventListener('click', (e) => {
    const replyBtn = e.target.closest('[data-reply-id]');
    if (replyBtn) { setReply(replyBtn.dataset.replyId); return; }
    const voiceBtn = e.target.closest('[data-voice-play]');
    if (voiceBtn) { toggleVoice(voiceBtn.dataset.voicePlay, voiceBtn); return; }
    const docBtn = e.target.closest('[data-doc-action]');
    if (docBtn) { showToast('Document preview is a mock in this prototype.'); return; }
  });
  els.cancelReply.addEventListener('click', () => { replyToId = null; renderReplyPreview(); });

  // Details / CRM edits
  els.detailAssigned.addEventListener('change', (e) => {
    const conv = activeConv();
    conv.assignedTo = e.target.value || null;
    renderConversationList();
    showToast(`Assigned to ${getEmployeeName(conv.assignedTo)} (mock).`);
  });
  els.detailLeadSource.addEventListener('change', (e) => { activeConv().leadSource = e.target.value; showToast('Lead source updated (mock).'); });
  els.detailStatus.addEventListener('change', (e) => { activeConv().customerStatus = e.target.value; showToast('Customer status updated (mock).'); });
  els.detailVehicle.addEventListener('input', (e) => { activeConv().interestedVehicle = e.target.value; });

  els.addLabelBtn.addEventListener('click', addLabel);
  els.newLabelInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addLabel(); } });
  els.detailLabels.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-label]');
    if (btn) removeLabel(Number(btn.dataset.removeLabel));
  });

  els.handlingSwitch.addEventListener('click', () => setHandling(activeConv().handling === 'ai' ? 'human' : 'ai'));
  els.takeoverBtn.addEventListener('click', () => setHandling('human'));
  els.resumeAiBtn.addEventListener('click', () => setHandling('ai'));
  els.saveNoteBtn.addEventListener('click', saveNote);

  els.openCustomerRecordBtn.addEventListener('click', () => {
    const conv = activeConv();
    if (!conv.linkedCustomerId) return;
    showToast(`Would open customer record ${conv.linkedCustomerId} in CRM (mock).`);
  });

  // Theme
  document.getElementById('themeToggle').addEventListener('click', () => {
    const html = document.documentElement;
    html.dataset.theme = html.dataset.theme === 'dark' ? 'light' : 'dark';
    showToast(`Theme: ${html.dataset.theme}`);
  });

  // Panel toggles
  const workspace = els.workspace;
  document.getElementById('toggleRightPanel').addEventListener('click', () => {
    detailsOpen = !detailsOpen;
    workspace.classList.toggle('details-open', detailsOpen);
    document.getElementById('toggleRightPanel').setAttribute('aria-pressed', String(detailsOpen));
  });
  document.getElementById('closeDetails').addEventListener('click', () => {
    detailsOpen = false;
    workspace.classList.remove('details-open');
    document.getElementById('toggleRightPanel').setAttribute('aria-pressed', 'false');
  });
  document.getElementById('closeDetailsMobile').addEventListener('click', () => {
    workspace.classList.remove('mobile-details');
    workspace.classList.add('mobile-chat');
  });
  document.getElementById('chatContactBtn').addEventListener('click', () => {
    if (window.innerWidth <= 1100) {
      workspace.classList.add('mobile-details');
      workspace.classList.remove('mobile-chat');
    } else {
      detailsOpen = true;
      workspace.classList.add('details-open');
      document.getElementById('toggleRightPanel').setAttribute('aria-pressed', 'true');
    }
  });
  document.getElementById('mobileBack').addEventListener('click', () => {
    workspace.classList.remove('mobile-chat', 'mobile-details');
  });

  // Mock nav buttons
  document.getElementById('mockNewChat').addEventListener('click', () => showToast('New chat is disabled in this mock prototype.'));
  document.getElementById('mockMenu').addEventListener('click', () => showToast('Menu placeholder (prototype).'));
  document.getElementById('openSettingsMock').addEventListener('click', () => showToast('Settings are not connected in this prototype.'));
  document.getElementById('chatSearchBtn').addEventListener('click', () => showToast('In-chat search is a visual placeholder in this prototype.'));
  document.querySelectorAll('.rail-btn[data-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.rail-btn[data-view]').forEach(b => { b.classList.toggle('is-active', b === btn); b.setAttribute('aria-pressed', String(b===btn)); });
      if (btn.dataset.view !== 'chats') showToast(`${btn.dataset.view} view is a placeholder in this prototype.`);
    });
  });

  // close popovers on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.popover-anchor')) {
      els.emojiPicker.hidden = true;
      els.attachMenu.hidden = true;
      els.emojiBtn.setAttribute('aria-expanded', 'false');
      els.attachBtn.setAttribute('aria-expanded', 'false');
    }
  });
}

function toggleVoice(msgId, btn) {
  // Mock playback: animate duration countdown
  const conv = activeConv();
  const msg = conv.messages.find(m => m.id === msgId);
  if (!msg || !msg.voice) return;
  const durEl = els.messages.querySelector(`[data-voice-dur="${CSS.escape(msgId)}"]`);
  if (btn.dataset.playing === 'true') {
    btn.dataset.playing = 'false';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M8 5l11 7-11 7z"/></svg>';
    clearInterval(btn._timer);
    if (durEl) durEl.textContent = formatDur(msg.voice.duration);
    return;
  }
  // stop others
  els.messages.querySelectorAll('[data-voice-play]').forEach(b => {
    if (b !== btn && b.dataset.playing === 'true') {
      b.dataset.playing = 'false';
      b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M8 5l11 7-11 7z"/></svg>';
      clearInterval(b._timer);
      const id = b.dataset.voicePlay;
      const m = conv.messages.find(x => x.id === id);
      const d = els.messages.querySelector(`[data-voice-dur="${CSS.escape(id)}"]`);
      if (m?.voice && d) d.textContent = formatDur(m.voice.duration);
    }
  });
  btn.dataset.playing = 'true';
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M7 5h3v14H7zM14 5h3v14h-3z"/></svg>';
  let remaining = msg.voice.duration;
  if (durEl) durEl.textContent = formatDur(remaining);
  btn._timer = setInterval(() => {
    remaining -= 1;
    if (durEl) durEl.textContent = formatDur(Math.max(0, remaining));
    if (remaining <= 0) {
      clearInterval(btn._timer);
      btn.dataset.playing = 'false';
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M8 5l11 7-11 7z"/></svg>';
      if (durEl) durEl.textContent = formatDur(msg.voice.duration);
    }
  }, 1000);
}

function init() {
  // preselect assigned-to-me friendly conversation
  activeConversationId = 'c1';
  bindEvents();
  renderConversationList();
  renderChatHeader();
  renderMessages();
  renderDetails();
  // open details by default on desktop
  if (window.innerWidth > 1100) {
    els.workspace.classList.add('details-open');
  }
}

document.addEventListener('DOMContentLoaded', init);
