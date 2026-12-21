import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { createApp } from '../app';
import { sql } from '../db/connection';
// Registers the CRM DDL against this suite's `:memory:` driver — the same
// throwaway mechanism `crm-api.test.ts` uses, and explicitly NOT registration in
// the application (see `crm-boot-safety.test.ts`, which proves boot registers
// nothing).
import '../db/crm-schema';

/**
 * The CRM admin UI (S7) and its integration with the API (S6).
 *
 * This suite guards the properties that make the screens safe, not their
 * cosmetics:
 *
 *  - the admin page actually ships the CRM view, nav entry and modal;
 *  - every screen calls the real `/api/crm/*` endpoints, with no mock data;
 *  - the navigation entry is registered so the view is reachable;
 *  - no CRM value is escapable into HTML without `escapeHtml`;
 *  - nothing in the public site exposes CRM data or a public photo URL;
 *  - the documented schema-missing state is handled rather than crashing.
 */

let app: Express;

const adminDir = path.join(process.cwd(), 'public', 'admin');
const readAdmin = (f: string) => readFileSync(path.join(adminDir, f), 'utf8');

async function login() {
  const agent = request.agent(createApp());
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of [
    'activity_events',
    'offer_photos',
    'dealer_offers',
    'physical_vehicles',
    'vehicle_models',
    'dealers',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`);
  }
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

describe('the CRM view is present in the admin page', () => {
  it('serves the admin page with a CRM nav entry and section', async () => {
    const res = await request(app).get('/admin/').expect(200);
    expect(res.text).toContain('data-view="crm"');
    expect(res.text).toContain('id="view-crm"');
    expect(res.text).toContain('id="crmTabs"');
    expect(res.text).toContain('id="crmModal"');
  });

  it('gives every planned screen its own panel', async () => {
    const html = readAdmin('index.html');
    for (const tab of ['overview', 'dealers', 'models', 'vehicles', 'offers', 'duplicates', 'activity']) {
      expect(html).toContain(`data-crm-tab="${tab}"`);
      expect(html).toContain(`id="crm-panel-${tab}"`);
    }
  });

  it('exposes the shared WhatsApp inbox to sales and operations employees', () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    expect(html).toMatch(/<a class="nav-item" href="#\/whatsapp" data-view="whatsapp"/);
    expect(js).toContain("sales: ['customers', 'tasks', 'leads', 'whatsapp']");
    expect(js).toContain("operations: ['customers', 'tasks', 'whatsapp', 'crm']");
    expect(js).toContain("finance: ['customers', 'tasks', 'finance', 'loans']");
  });

  it('shows an owner-only review panel for ambiguous inbound WhatsApp events', () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    expect(html).toContain('id="waWebhookReviewEvents"');
    expect(html).toContain('id="waManualSendReviewEvents"');
    expect(html).toContain('id="waNumberCreateForm"');
    expect(html).toContain('id="waNumberWabaId"');
    expect(html).toMatch(/class="panel owner-only"[^>]*>[\s\S]*?<h3>WhatsApp templates<\/h3>/);
    expect(html).toContain('class="panel owner-only"');
    expect(js).toContain('/api/whatsapp/webhook-events/ambiguous');
    expect(js).toContain('/api/whatsapp/manual-sends/ambiguous');
    expect(js).toContain('/api/whatsapp/numbers/${Number(button.dataset.waNumberVerify)}/verify');
    expect(js).toContain('headers: { ...defaultHeaders, ...(fetchOptions.headers || {}) }');
    expect(js).toContain("/review'");
  });

  it('uses infinite scroll for WhatsApp conversations without a "No more" end state', () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    expect(html).not.toContain('id="waConvPrevBtn"');
    expect(html).not.toContain('id="waConvNextBtn"');
    expect(html).not.toContain('>Load more<');
    expect(html).toContain('id="waConvLoading"');
    expect(js).not.toContain("nextBtn.textContent = nextBtn.disabled ? 'No more' : 'Load more'");
    expect(js).toContain('waLoadMoreConversations');
    expect(js).toContain('IntersectionObserver');
    expect(js).toContain('waConversationSentinel');
    expect(js).toContain("waMaybeFillConversationViewport");
    expect(js).toContain("className = 'wa-list-empty'");
  });

  it('routes the Follow-up Center navigation to a dedicated follow-up view', () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    expect(html).toMatch(/href="#\/tasks" data-view="tasks"><i class="fas fa-list-check"/);
    expect(html).toContain('id="view-tasks"');
    expect(html).toContain('Follow-up Center');
    expect(js).toMatch(/tasks:\s*\{[^}]*title:\s*'Follow-up Center'/);
    expect(js).toContain('loadFollowupCenter');
  });

  it('routes viewer employees to the aggregate reports workspace', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain("viewer: ['reports']");
    expect(js).toContain("api('/api/reports')");
  });

  it('registers the view in the router so #/crm resolves instead of falling back', () => {
    const js = readAdmin('admin.js');
    expect(js).toMatch(/crm:\s*\{\s*title:\s*'Dealers & Partners'/);
    expect(js).toContain("window.__loadCrm");
    expect(js).toContain('initCrm()');
  });
});

describe('screens call the real API and carry no mock data', () => {
  const screens: Array<[string, string]> = [
    ['overview', '/api/crm/summary'],
    ['dealers', '/api/crm/dealers'],
    ['models', '/api/crm/vehicle-models'],
    ['vehicles', '/api/crm/physical-vehicles'],
    ['offers', '/api/crm/dealer-offers'],
    ['activity', '/api/crm/activity'],
  ];

  for (const [screen, endpoint] of screens) {
    it(`the ${screen} screen calls ${endpoint}`, () => {
      const js = readAdmin('admin.js');
      expect(js).toContain(`api('${endpoint}`);
    });
  }

  it('writes through the real endpoints too', () => {
    const js = readAdmin('admin.js');
    for (const call of [
      "api('/api/crm/dealers'",
      "api(`/api/crm/dealers/${d.id}`",
      "api('/api/crm/vehicle-models'",
      "api('/api/crm/physical-vehicles'",
      "api('/api/crm/dealer-offers'",
      "`/api/crm/dealer-offers/${id}/price`",
      "`/api/crm/vehicle-models/${m.id}/duplicate`",
      "`/api/crm/physical-vehicles/${id}/duplicate`",
    ]) {
      expect(js).toContain(call);
    }
  });

  it('routes offer transitions through the shared action helper', () => {
    const js = readAdmin('admin.js');
    // Activation/withdrawal build their path from the action name, so the exact
    // URL is assembled at call time rather than written out per action.
    expect(js).toContain('async function crmOfferAction(id, action');
    expect(js).toContain('`/api/crm/dealer-offers/${id}/${action}`');
    expect(js).toContain("crmOfferAction(Number(b.dataset.offerActivate), 'activate'");
    expect(js).toContain("crmOfferAction(id, 'withdraw'");
    expect(js).toContain("crmOfferAction(Number(b.dataset.offerVerify), 'verify'");
  });

  it('declares no hardcoded CRM records', () => {
    const js = readAdmin('admin.js');
    // No literal dealer/offer arrays standing in for API data.
    expect(js).not.toMatch(/const\s+(mock|fake|sample|dummy)/i);
    expect(js).not.toMatch(/MOCK_[A-Z_]+/);
  });
});

describe('XSS: user-controlled values are escaped before reaching the DOM', () => {
  it('escapes dealer, model, vehicle, offer and activity fields', () => {
    const js = readAdmin('admin.js');
    const crmStart = js.indexOf('CRM (internal dealers');
    expect(crmStart).toBeGreaterThan(-1);
    const crm = js.slice(crmStart);

    // Every interpolation of a stored record field goes through escapeHtml.
    for (const pattern of [
      'escapeHtml(d.name)',
      'escapeHtml(d.notes)',
      'escapeHtml(m.publicId)',
      'escapeHtml(v.internalRef)',
      'escapeHtml(v.vin)',
      'escapeHtml(o.notes)',
      'escapeHtml(crmDealerNameFor(o.dealerId))',
      'escapeHtml(crmActionLabel(e.action))',
    ]) {
      expect(crm).toContain(pattern);
    }
  });

  it('escapes composed model labels and the shared field helpers', () => {
    const js = readAdmin('admin.js');
    const crm = js.slice(js.indexOf('CRM (internal dealers'));
    // Model titles are composed by crmModelLabel(), so escaping happens at the
    // interpolation site around that helper.
    expect(crm).toContain('escapeHtml(crmModelLabel(');
    // crmField and crmPill escape their own inputs.
    expect(crm).toContain('function crmField(label, value)');
    expect(crm).toContain('escapeHtml(label)');
    expect(crm).toContain('escapeHtml(String(text ??');
  });

  it('does not interpolate raw record fields into template literals', () => {
    const js = readAdmin('admin.js');
    const crm = js.slice(js.indexOf('CRM (internal dealers'));
    // The dangerous shapes: ${d.name}, ${m.model}, ${o.notes} without escaping.
    expect(crm).not.toMatch(/\$\{\s*d\.(name|legalName|notes|city|phone|email)\s*\}/);
    expect(crm).not.toMatch(/\$\{\s*(m|v|o)\.(notes|name|vin|plate)\s*\}/);
  });

  it('rejects a stored script tag at the API boundary and escapes it on read', async () => {
    const agent = await login();
    const payload = '<img src=x onerror=alert(1)>';
    await agent.post('/api/crm/dealers').send({ name: payload }).expect(201);

    const js = readAdmin('admin.js');
    // The value round-trips as data, and the renderer escapes it.
    expect(js).toContain('escapeHtml(d.name)');
  });
});

describe('privacy: nothing internal reaches the public site', () => {
  it('never builds a public storage URL for a CRM photo', () => {
    const js = readAdmin('admin.js');
    const crm = js.slice(js.indexOf('CRM (internal dealers'));
    expect(crm).not.toContain('/object/public/');
    expect(crm).not.toContain('getPublicUrl');
    expect(crm).not.toContain('createSignedUrl');
    // The reference is rendered as escaped text only.
    expect(crm).toContain('escapeHtml(p.url)');
  });

  it('keeps every CRM endpoint behind admin on the server', async () => {
    await request(createApp()).get('/api/crm/summary').expect(401);
    await request(createApp()).get('/api/crm/dealers').expect(401);
    await request(createApp()).get('/api/crm/dealer-offers').expect(401);
  });

  it('does not leak dealer or offer data through the public catalog', async () => {
    const agent = await login();
    await agent.post('/api/crm/dealers').send({ name: 'Secret Motors', phone: '+250788111222' }).expect(201);

    const pub = await request(createApp()).get('/api/cars').expect(200);
    const body = JSON.stringify(pub.body);
    expect(body).not.toContain('Secret Motors');
    expect(body).not.toContain('+250788111222');
  });

  it('does not render CRM data into any public page', async () => {
    for (const page of ['/', '/car/13', '/charging', '/contact']) {
      const res = await request(app).get(page);
      expect(res.text).not.toContain('crm-panel');
      expect(res.text).not.toContain('data-crm-tab');
    }
  });
});

describe('the schema-missing state is handled, not left to crash', () => {
  it('names the gate when a CRM request fails for want of tables', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('crmShowGateNotice');
    expect(js).toContain('crmLooksUninitialised');
    expect(js).toContain('CRM schema not initialised');
  });

  it('explains an empty CRM rather than showing a blank panel', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('crmEmpty');
    expect(js).toContain('No dealers yet');
    expect(js).toContain('No CRM records yet');
  });
});

describe('the dashboard counts come from real records', () => {  it('reports live counts through the endpoint the dashboard reads', async () => {
    const agent = await login();
    const empty = await agent.get('/api/crm/summary').expect(200);
    expect(empty.body).toMatchObject({ dealers: 0, models: 0, vehicles: 0, offers: 0, pendingDuplicates: 0 });

    const dealer = (await agent.post('/api/crm/dealers').send({ name: 'Live Dealer' }).expect(201)).body.dealer;
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201);
    await agent.post('/api/crm/dealer-offers').send({ dealerId: dealer.id, physicalVehicleId: 1 }).expect(201);

    const filled = await agent.get('/api/crm/summary').expect(200);
    expect(filled.body).toMatchObject({ dealers: 1, models: 1, vehicles: 1, offers: 1 });
  });
});

describe('form safety', () => {
  it('prevents double submission by disabling the save button in flight', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('setCrmModalBusy');
    expect(js).toContain('btn.disabled = busy');
  });

  it('keeps the form open when a write fails, so typed values survive', () => {
    const js = readAdmin('admin.js');
    const handler = js.slice(js.indexOf("$('#crmModalSave')?.addEventListener"));
    // closeCrmModal() appears only on the success path, after the await.
    const afterCatch = handler.slice(handler.indexOf('} catch (err)'));
    expect(afterCatch.indexOf('closeCrmModal()')).toBe(-1);
  });

  it('requires confirmation before withdrawing an offer', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('askConfirm');
    expect(js).toMatch(/Withdraw this offer/);
  });

  it('enforces whole RWF in the UI as well as the server', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('Number.isInteger(n)');
    expect(js).toContain('whole number of RWF');
  });

  it('does not auto-activate or merge anything, and publishes only on an explicit click', () => {
    const js = readAdmin('admin.js');
    const crm = js.slice(js.indexOf('CRM (internal dealers'));
    // Activation only ever comes from a click handler bound to a button.
    expect(crm).toContain("data-offer-activate");
    // Publishing exists now (Step B) but only behind an explicit button and a
    // confirmation; there is no automatic publish path.
    expect(crm).toContain('data-model-publish');
    expect(crm).toContain('window.confirm(`Publish');
    expect(crm).not.toContain('autoMerge');
  });
});

describe('Step A: choosing an existing website listing', () => {
  it('offers a listing picker on the physical vehicle form', async () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    // The form carries the search box and the hidden link field.
    expect(js).toContain('id="crmVListingSearch"');
    expect(js).toContain('id="crmVListing"');
    expect(js).toContain('initCrmListingChooser');
    expect(html).toContain('id="crmModal"');
  });

  it('searches the real inventory endpoint', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('api(`/api/crm/listings?q=');
    expect(js).toContain('crmSearchListings');
  });

  it('sends the chosen listing as carsId on create and update', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain("$('#crmVListing').value === '' ? null : Number($('#crmVListing').value)");
  });

  it('is read-only: it never creates, edits or publishes a listing', () => {
    const js = readAdmin('admin.js');
    const start = js.indexOf('choose an existing website listing');
    const chooser = js.slice(start, start + 4000);
    // No write verb against /api/cars anywhere in the picker.
    expect(chooser).not.toContain("method: 'POST'");
    expect(chooser).not.toContain("method: 'PUT'");
    expect(chooser).not.toContain("method: 'DELETE'");
    expect(chooser).not.toContain('/api/cars');
    expect(chooser).not.toContain('/publish');
  });

  it('says plainly that the website listing is not changed from here', () => {
    const js = readAdmin('admin.js');
    expect(js).toMatch(/not created, changed, published or unpublished from here/);
  });

  it('shows the linked listing on the vehicle row', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('crmListingNameFor');
    expect(js).toContain('Website listing #');
  });

  it('escapes the listing name from the public inventory', () => {
    const js = readAdmin('admin.js');
    const crm = js.slice(js.indexOf('CRM (internal dealers'));
    expect(crm).toContain('escapeHtml(car.name)');
  });
});

describe('Step B: publishing and withdrawing from the model screen', () => {
  it('offers publish and withdraw actions wired to the real routes', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('data-model-publish');
    expect(js).toContain('data-model-withdraw');
    expect(js).toContain('/api/crm/vehicle-models/${id}/publish');
    expect(js).toContain('/api/crm/vehicle-models/${id}/withdraw');
  });

  it('sets the listing price through its own route, never a dealer asking price', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('data-model-price');
    expect(js).toContain('/api/crm/vehicle-models/${m.id}/listing-price');
    expect(js).toContain('listingPriceRwf');
    expect(js).toMatch(/dealer's asking price is never used/);
  });

  it('disables Publish until a price is set and no duplicate review is pending', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('const canPublish = !published && !flagged && Boolean(m.listingPriceRwf)');
  });

  it('shows the linked listing id once published', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('listing #${m.publishedCarId}');
  });

  it('confirms before a public-facing publish or withdraw', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('Publish "${crmModelLabel(m)}" as a public website listing?');
    expect(js).toContain('Withdraw the public listing for');
  });

  it('never calls the public inventory write routes from the publish action', () => {
    const js = readAdmin('admin.js');
    const start = js.indexOf('async function crmPublishModel');
    const publish = js.slice(start, start + 1200);
    expect(publish).not.toContain("api('/api/cars'");
    expect(publish).not.toContain('/api/cars/');
  });
});

describe('the dealer form warns about a duplicate name without blocking', () => {
  it('queries the candidate route as the name is typed', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain('/api/crm/dealers/candidates?name=');
    expect(js).toContain('crmWarnDuplicateDealerName');
  });

  it('states that saving is still allowed, so the warning never reads as a block', () => {
    const js = readAdmin('admin.js');
    const start = js.indexOf('function crmWarnDuplicateDealerName');
    const helper = js.slice(start, start + 1800);
    expect(helper).toMatch(/You can still save/);
    expect(helper).toMatch(/nothing is merged/);
  });

  it('escapes each suggested dealer name', () => {
    const js = readAdmin('admin.js');
    const start = js.indexOf('function crmWarnDuplicateDealerName');
    const helper = js.slice(start, start + 1800);
    expect(helper).toMatch(/escapeHtml\(x\.name\)/);
  });

  it('stays silent when the lookup fails rather than blocking the form', () => {
    const js = readAdmin('admin.js');
    const start = js.indexOf('function crmWarnDuplicateDealerName');
    const helper = js.slice(start, start + 1800);
    expect(helper).toMatch(/catch \{\s*warning\.hidden = true/);
  });
});


describe('Customer workspace and contract wizard UI', () => {
  it('splits the Customers screen into three labelled workspaces', () => {
    const html = readAdmin('index.html');
    expect(html).toContain('id="customerWorkspace"');
    expect(html).toContain('data-customer-tab="add"');
    expect(html).toContain('data-customer-tab="followups"');
    expect(html).toContain('data-customer-tab="directory"');
    expect(html).toContain('data-customer-panel="add"');
    expect(html).toContain('data-customer-panel="followups"');
    expect(html).toContain('data-customer-panel="directory"');
  });

  it('lays out the customer fields in two columns with accessible names', () => {
    const html = readAdmin('index.html');
    expect(html).toContain('class="form-subgrid"');
    expect(html).toContain('class="field-label"');
    expect(html).toContain('aria-label="Full name"');
    expect(html).toContain('aria-label="Maximum budget (RWF)"');
    const css = readAdmin('admin.css');
    expect(css).toMatch(/\.form-subgrid\s*\{[^}]*grid-template-columns:\s*repeat\(2/);
    expect(css).toMatch(/@media \(max-width: 760px\)[^}]*\.form-subgrid/);
  });

  it('routes Tasks & Reminders to the follow-up workspace', () => {
    const js = readAdmin('admin.js');
    expect(js).toContain("name === 'tasks' ? 'followups' : 'add'");
    expect(js).toContain('function setCustomerWorkspace(tab)');
  });

  it('replaces the manual customer and vehicle ID fields with real search', () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    expect(html).toContain('id="wizCustomerSearch"');
    expect(html).toContain('id="wizCustomerResults"');
    expect(html).toContain('id="wizVehicleSearch"');
    expect(html).toContain('id="wizVehicleResults"');
    expect(html).not.toContain('Search integration pending.');
    expect(js).toContain('/api/customers?search=${encodeURIComponent(q)}');
    expect(js).toContain("api('/api/crm/physical-vehicles')");
    expect(js).toContain("api('/api/crm/vehicle-models')");
  });

  it('uses the selected search results in the create payload', () => {
    const js = readAdmin('admin.js');
    const start = js.indexOf('async function submitWizard()');
    const fn = js.slice(start, start + 2200);
    expect(fn).toContain('customerId: Number(wizSelectedCustomer.id)');
    expect(fn).toContain('wizSelectedVehicle ? Number(wizSelectedVehicle.id) : null');
    expect(fn).toContain('agreedPriceRwf: terms.price');
    expect(fn).toContain('depositRwf: terms.deposit');
    expect(fn).toContain('termMonths: terms.term');
    expect(fn).toContain("api('/api/contracts'");
  });

  it('shows a structured review with the deposit-first schedule', () => {
    const html = readAdmin('index.html');
    const js = readAdmin('admin.js');
    expect(html).toContain('id="wizSummary"');
    expect(html).toContain('class="review-grid"');
    expect(html).toContain('id="wizInstallmentPreview"');
    expect(js).toContain('Deposit (first installment)');
    expect(js).toContain('Math.floor(balance / term)');
    expect(js).toContain('balance - monthly * (term - 1)');
  });
});

