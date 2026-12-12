# Derrick Motors WhatsApp Workspace — Standalone UI Prototype

This folder is a **standalone frontend prototype** (mock data only). It is intentionally isolated from the existing Derrick Motors CRM/WhatsApp production code.

## What this is
- WhatsApp Desktop-like 3-panel UI (conversations, active chat, contact/CRM panel)
- Local mock interactions (select conversation, filter/search, send message, reply, emoji, attachment mock, voice-note mock, notes/labels/handling toggles)
- Dark/light theme toggle
- No backend connections

## What this is NOT
- No Supabase
- No Meta WhatsApp Cloud API
- No existing CRM endpoints
- No AI service calls
- No production database
- No changes to existing production files

## Run locally
From the repository root:

```powershell
cd C:\Users\USER\Desktop\derrick-motors\prototypes\whatsapp-desktop
python -m http.server 4173
```

Then open: http://localhost:4173

Alternative (Node):

```powershell
npx --yes serve .
```

## Files
- `index.html` — layout/structure
- `styles.css` — visual design (dark/light, responsive)
- `app.js` — mock data + local interactions

## Integration note (future)
This prototype is designed to be reviewed first. After approval, the UI can be mapped to the existing WhatsApp inbox APIs/services (`/api/whatsapp/*`, SSE events, conversation/message models) in a separate implementation phase.
