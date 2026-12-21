/* Follow-up Center (dedicated view) - uses existing admin globals: api, escapeHtml, showToast, $, currentSession */
(function () {
  const TZ = 'Africa/Kigali';
  const state = { view: 'today', tasks: [], employees: [], customers: [], summary: null, loading: false };

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d).replace(',', '');
  }
  function toKigaliInputValue(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    // en-CA gives YYYY-MM-DD, 24h time gives HH:mm in Kigali.
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
    const get = (t) => parts.find(p => p.type === t)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  }
  function fromKigaliInput(value) {
    // datetime-local value is interpreted as Kigali wall time.
    const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (!m) return null;
    const [, y, mo, d, h, mi] = m.map(Number);
    // Create a date using UTC then adjust by Kigali offset at that moment (+02:00, no DST).
    // Kigali is fixed UTC+2.
    const utcMs = Date.UTC(y, mo - 1, d, h - 2, mi, 0);
    return new Date(utcMs).toISOString();
  }
  function isOverdue(task) {
    if (!task || task.status === 'completed' || task.status === 'cancelled') return false;
    const t = new Date(task.dueAt).getTime();
    return Number.isFinite(t) && t < Date.now();
  }
  function startOfTodayKigaliIso() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (t) => Number(parts.find(p => p.type === t)?.value || 0);
    const utcMs = Date.UTC(get('year'), get('month') - 1, get('day'), -2, 0, 0); // Kigali midnight
    return new Date(utcMs).toISOString();
  }
  function endOfTodayKigaliIso() {
    const start = new Date(startOfTodayKigaliIso()).getTime();
    return new Date(start + 24 * 60 * 60 * 1000).toISOString();
  }

  function statusLabel(s) {
    return ({ open: 'Open', in_progress: 'In progress', waiting_customer: 'Waiting for customer', waiting_bank: 'Waiting for bank', waiting_vehicle: 'Waiting for vehicle', completed: 'Completed', cancelled: 'Cancelled' })[s] || s;
  }
  function priorityLabel(p) { return ({ low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' })[p] || p; }
  function categoryLabel(c) { return ({ call: 'Call', whatsapp: 'WhatsApp', meeting: 'Meeting', showroom_visit: 'Showroom visit', test_drive: 'Test drive', financing: 'Financing', documents: 'Documents', vehicle_sourcing: 'Vehicle sourcing', other: 'Other', general: 'General' })[c] || c; }
  function outcomeLabel(o) {
    return ({ contacted_successfully: 'Contacted successfully', no_answer: 'No answer', phone_switched_off: 'Phone switched off', customer_requested_callback: 'Customer requested callback', customer_interested: 'Customer interested', customer_not_interested: 'Customer not interested', changed_vehicle_preference: 'Changed vehicle preference', changed_budget: 'Changed budget', waiting_for_financing: 'Waiting for financing', waiting_for_vehicle_availability: 'Waiting for vehicle availability', deal_completed: 'Deal completed', other: 'Other' })[o] || (o || '—');
  }

  function setSummary(s) {
    state.summary = s || {};
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v ?? 0); };
    set('fcTodayCount', s?.today); set('fcOverdueCount', s?.overdue); set('fcInProgressCount', s?.inProgress); set('fcOpenCount', s?.openTotal);
    set('fcTabToday', s?.today); set('fcTabOverdue', s?.overdue); set('fcTabUpcoming', s?.upcoming); set('fcTabInProgress', s?.inProgress);
    set('fcTabWaitingCustomer', s?.waitingCustomer); set('fcTabWaitingBank', s?.waitingBank); set('fcTabWaitingVehicle', s?.waitingVehicle);
    set('fcTabCompleted', s?.completed); set('fcTabCancelled', s?.cancelled); set('fcTabOpen', s?.openTotal);
  }

  async function loadEmployees() {
    if (!currentSession?.isAdmin) { state.employees = []; return; }
    try { const data = await api('/api/admin/employees'); state.employees = (data.employees || []).filter(e => e.status === 'active'); }
    catch { state.employees = []; }
  }
  async function loadCustomers() {
    try { const data = await api('/api/customers'); state.customers = data.customers || []; }
    catch { state.customers = []; }
  }
  function fillSelectOptions() {
    const cust = document.getElementById('fcCustomerId');
    if (cust) cust.innerHTML = '<option value="">Select customer</option>' + state.customers.map(c => `<option value="${Number(c.id)}">${escapeHtml(c.name)} — ${escapeHtml(c.phone || 'No phone')}</option>`).join('');
    const emp = document.getElementById('fcEmployeeId');
    const empFilter = document.getElementById('fcEmployeeFilter');
    if (emp) emp.innerHTML = '<option value="">Select employee</option>' + state.employees.map(e => `<option value="${Number(e.id)}">${escapeHtml(e.fullName)} (${escapeHtml(e.role)})</option>`).join('');
    if (empFilter) empFilter.innerHTML = '<option value="">All employees</option>' + state.employees.map(e => `<option value="${Number(e.id)}">${escapeHtml(e.fullName)}</option>`).join('');
    if (!currentSession?.isAdmin) {
      const field = document.getElementById('fcEmployeeField'); if (field) field.hidden = true;
      if (emp) emp.required = false;
      if (empFilter) empFilter.hidden = true;
    }
  }

  function buildQuery() {
    const params = new URLSearchParams();
    const view = state.view;
    const now = new Date().toISOString();
    const todayStart = startOfTodayKigaliIso();
    const todayEnd = endOfTodayKigaliIso();
    if (view === 'today') { params.set('dueAfter', todayStart); params.set('dueBefore', todayEnd); }
    else if (view === 'overdue') { params.set('overdue', 'true'); }
    else if (view === 'upcoming') { params.set('dueAfter', todayEnd); }
    else if (view === 'in_progress') { params.set('status', 'in_progress'); }
    else if (view === 'waiting_customer') { params.set('status', 'waiting_customer'); }
    else if (view === 'waiting_bank') { params.set('status', 'waiting_bank'); }
    else if (view === 'waiting_vehicle') { params.set('status', 'waiting_vehicle'); }
    else if (view === 'completed') { params.set('status', 'completed'); }
    else if (view === 'cancelled') { params.set('status', 'cancelled'); }
    else if (view === 'all') { /* no status filter, backend returns non-archived */ }
    // For today/upcoming/overdue we don't force open-only; backend overdue already excludes completed/cancelled. today/upcoming may include open statuses - filter client-side.
    const q = document.getElementById('fcSearch')?.value.trim(); if (q) params.set('search', q);
    const emp = document.getElementById('fcEmployeeFilter')?.value; if (emp) params.set('employeeId', emp);
    const pr = document.getElementById('fcPriorityFilter')?.value; if (pr) params.set('priority', pr);
    const cat = document.getElementById('fcCategoryFilter')?.value; if (cat) params.set('category', cat);
    params.set('limit', '200');
    return params.toString();
  }

  function filterClientSide(tasks) {
    const view = state.view;
    if (view === 'today') return tasks.filter(t => t.status !== 'completed' && t.status !== 'cancelled');
    if (view === 'upcoming') return tasks.filter(t => t.status !== 'completed' && t.status !== 'cancelled');
    if (view === 'all') return tasks.filter(t => t.status !== 'completed' && t.status !== 'cancelled');
    return tasks;
  }

  function taskRow(task) {
    const overdue = isOverdue(task);
    const dueCls = overdue ? 'fc-overdue' : '';
    const meta = [categoryLabel(task.category), task.outcome ? `Outcome: ${outcomeLabel(task.outcome)}` : null].filter(Boolean).join(' · ');
    const desc = task.description ? `<div class="muted small">${escapeHtml(task.description)}</div>` : '';
    const outcomeNote = task.outcomeNote ? `<div class="muted small">Note: ${escapeHtml(task.outcomeNote)}</div>` : '';
    const actions = [];
    if (task.status !== 'completed' && task.status !== 'cancelled') {
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="start" data-id="${task.id}">Start</button>`);
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="complete" data-id="${task.id}">Complete</button>`);
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="reschedule" data-id="${task.id}">Reschedule</button>`);
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="edit" data-id="${task.id}">Edit</button>`);
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="cancel" data-id="${task.id}">Cancel</button>`);
    } else {
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="reopen" data-id="${task.id}">Reopen</button>`);
    }
    if (task.status !== 'completed' && task.status !== 'cancelled') {
      actions.push(`<button type="button" class="btn-ghost btn-sm" data-fc-action="outcome" data-id="${task.id}">Outcome</button>`);
    }
    return `<tr class="${dueCls}">
      <td><div>${escapeHtml(fmtDateTime(task.dueAt))}</div>${overdue ? '<span class="status-pill is-red">Overdue</span>' : ''}</td>
      <td><strong>${escapeHtml(task.title)}</strong>${desc}<div class="muted small">${escapeHtml(meta)}</div>${outcomeNote}</td>
      <td>${escapeHtml(task.customerName || '—')}${task.customerId ? `<div><button type="button" class="btn-link" data-fc-open-customer="${Number(task.customerId)}">Open customer</button></div>` : ''}</td>
      <td>${escapeHtml(task.employeeName || '—')}</td>
      <td><span class="status-pill">${escapeHtml(priorityLabel(task.priority))}</span></td>
      <td><span class="status-pill">${escapeHtml(statusLabel(task.status))}</span></td>
      <td><div class="fc-actions">${actions.join('')}</div></td>
    </tr>`;
  }

  async function loadTasks() {
    const tbody = document.getElementById('fcRows');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="7">Loading follow-ups...</td></tr>';
    try {
      const data = await api(`/api/tasks?${buildQuery()}`);
      state.tasks = filterClientSide(data.tasks || []);
      tbody.innerHTML = state.tasks.length ? state.tasks.map(taskRow).join('') : '<tr><td colspan="7">No follow-ups found for this view.</td></tr>';
      const label = document.getElementById('fcCountLabel');
      if (label) label.textContent = `${state.tasks.length} shown${typeof data.total === 'number' ? ` (total ${data.total})` : ''}`;
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="error-text">${escapeHtml(err.message || 'Could not load follow-ups')}</td></tr>`;
    }
  }

  async function loadSummary() {
    try { const data = await api('/api/tasks/summary'); setSummary(data.summary || {}); } catch { /* non-blocking */ }
  }

  async function refresh() {
    await Promise.all([loadSummary(), loadTasks()]);
  }

  function openModal(title, bodyHtml, onSubmit) {
    closeModal();
    const wrap = document.createElement('div');
    wrap.id = 'fcModal';
    wrap.className = 'fc-modal-backdrop';
    wrap.innerHTML = `<div class="fc-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="fc-modal-head"><h3>${escapeHtml(title)}</h3><button type="button" class="btn-ghost btn-sm" id="fcModalClose">Close</button></div>
      <form id="fcModalForm"><div class="fc-modal-body">${bodyHtml}</div>
      <div class="form-actions"><button type="submit" class="btn-primary">Save</button><span class="status" id="fcModalStatus" role="status"></span></div></form>
    </div>`;
    document.body.appendChild(wrap);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
    wrap.querySelector('#fcModalClose')?.addEventListener('click', closeModal);
    wrap.querySelector('#fcModalForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const status = wrap.querySelector('#fcModalStatus');
      if (status) status.textContent = 'Saving...';
      try {
        await onSubmit(new FormData(e.currentTarget), e.currentTarget);
        closeModal();
        showToast('Follow-up updated', 'success');
        await refresh();
        if (window.loadCustomers) { /* keep old view in sync when user navigates back */ }
      } catch (err) {
        if (status) status.textContent = err.message || 'Could not save.';
      }
    });
  }
  function closeModal() { document.getElementById('fcModal')?.remove(); }

  function employeeOptions(selectedId) {
    if (!currentSession?.isAdmin) return '';
    return `<label class="field"><span class="field-label">Assigned employee</span><select name="employeeId">${state.employees.map(e => `<option value="${e.id}" ${Number(selectedId)===Number(e.id)?'selected':''}>${escapeHtml(e.fullName)} (${escapeHtml(e.role)})</option>`).join('')}</select></label>`;
  }

  async function handleAction(action, id) {
    const task = state.tasks.find(t => Number(t.id) === Number(id));
    if (!task) return;
    try {
      if (action === 'start') {
        await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'in_progress' }) });
        showToast('Follow-up marked in progress', 'success'); await refresh(); return;
      }
      if (action === 'complete') {
        openModal('Complete follow-up', `
          <label class="field"><span class="field-label">Outcome</span><select name="outcome"><option value="">Select outcome</option>
            <option value="contacted_successfully">Contacted successfully</option><option value="no_answer">No answer</option><option value="phone_switched_off">Phone switched off</option><option value="customer_requested_callback">Customer requested callback</option><option value="customer_interested">Customer interested</option><option value="customer_not_interested">Customer not interested</option><option value="changed_vehicle_preference">Changed vehicle preference</option><option value="changed_budget">Changed budget</option><option value="waiting_for_financing">Waiting for financing</option><option value="waiting_for_vehicle_availability">Waiting for vehicle availability</option><option value="deal_completed">Deal completed</option><option value="other">Other</option>
          </select></label>
          <label class="field"><span class="field-label">Outcome note</span><textarea name="outcomeNote" maxlength="2000" rows="3" placeholder="What happened?"></textarea></label>
          <label class="field"><span class="field-label">Next follow-up (optional)</span><input name="nextDueAt" type="datetime-local"><span class="muted small">Leave empty if no next follow-up is needed.</span></label>
        `, async (fd) => {
          const outcome = fd.get('outcome') || null;
          const outcomeNote = fd.get('outcomeNote') || null;
          await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed', outcome, outcomeNote }) });
          const nextDueAt = fd.get('nextDueAt');
          if (nextDueAt) {
            const iso = fromKigaliInput(nextDueAt);
            if (!iso) throw new Error('Invalid next follow-up date/time');
            await api('/api/tasks', { method: 'POST', body: JSON.stringify({ customerId: task.customerId, employeeId: task.assignedEmployeeId, title: `Follow up: ${task.title}`.slice(0,180), description: outcomeNote || `Next step after: ${task.title}`, dueAt: iso, priority: task.priority, category: task.category || 'general' }) });
          }
        });
        return;
      }
      if (action === 'cancel') {
        openModal('Cancel follow-up', `
          <p class="muted">Cancel this follow-up? It will remain in history.</p>
          <label class="field"><span class="field-label">Reason / note</span><textarea name="outcomeNote" maxlength="2000" rows="3" placeholder="Why was this cancelled?"></textarea></label>
        `, async (fd) => {
          await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'cancelled', outcomeNote: fd.get('outcomeNote') || null }) });
        });
        return;
      }
      if (action === 'reopen') {
        await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'open' }) });
        showToast('Follow-up reopened', 'success'); await refresh(); return;
      }
      if (action === 'reschedule') {
        openModal('Reschedule follow-up', `
          <label class="field"><span class="field-label">New due date &amp; time (Kigali)</span><input name="dueAt" type="datetime-local" required value="${escapeHtml(toKigaliInputValue(task.dueAt))}"></label>
          <label class="field"><span class="field-label">Note</span><textarea name="description" maxlength="2000" rows="3">${escapeHtml(task.description || '')}</textarea></label>
        `, async (fd) => {
          const iso = fromKigaliInput(fd.get('dueAt'));
          if (!iso) throw new Error('Invalid due date/time');
          await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ dueAt: iso, description: fd.get('description') || null }) });
        });
        return;
      }
      if (action === 'outcome') {
        openModal('Record outcome', `
          <label class="field"><span class="field-label">Outcome</span><select name="outcome"><option value="">Select outcome</option>
            <option value="contacted_successfully">Contacted successfully</option><option value="no_answer">No answer</option><option value="phone_switched_off">Phone switched off</option><option value="customer_requested_callback">Customer requested callback</option><option value="customer_interested">Customer interested</option><option value="customer_not_interested">Customer not interested</option><option value="changed_vehicle_preference">Changed vehicle preference</option><option value="changed_budget">Changed budget</option><option value="waiting_for_financing">Waiting for financing</option><option value="waiting_for_vehicle_availability">Waiting for vehicle availability</option><option value="deal_completed">Deal completed</option><option value="other">Other</option>
          </select></label>
          <label class="field"><span class="field-label">Status</span><select name="status">
            <option value="in_progress" ${task.status==='in_progress'?'selected':''}>In progress</option>
            <option value="waiting_customer" ${task.status==='waiting_customer'?'selected':''}>Waiting for customer</option>
            <option value="waiting_bank" ${task.status==='waiting_bank'?'selected':''}>Waiting for bank</option>
            <option value="waiting_vehicle" ${task.status==='waiting_vehicle'?'selected':''}>Waiting for vehicle</option>
            <option value="open" ${task.status==='open'?'selected':''}>Open</option>
            <option value="completed">Completed</option>
          </select></label>
          <label class="field"><span class="field-label">Outcome note</span><textarea name="outcomeNote" maxlength="2000" rows="3">${escapeHtml(task.outcomeNote || '')}</textarea></label>
          <label class="field"><span class="field-label">Next follow-up (optional)</span><input name="nextDueAt" type="datetime-local"><span class="muted small">Schedule next contact if needed.</span></label>
        `, async (fd) => {
          const body = { outcome: fd.get('outcome') || null, outcomeNote: fd.get('outcomeNote') || null, status: fd.get('status') || task.status };
          await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
          const nextDueAt = fd.get('nextDueAt');
          if (nextDueAt) {
            const iso = fromKigaliInput(nextDueAt);
            if (!iso) throw new Error('Invalid next follow-up date/time');
            await api('/api/tasks', { method: 'POST', body: JSON.stringify({ customerId: task.customerId, employeeId: task.assignedEmployeeId, title: `Follow up: ${task.title}`.slice(0,180), description: String(fd.get('outcomeNote') || `Next step after: ${task.title}`), dueAt: iso, priority: task.priority, category: task.category || 'general' }) });
          }
        });
        return;
      }
      if (action === 'edit') {
        openModal('Edit follow-up', `
          <label class="field"><span class="field-label">Title</span><input name="title" maxlength="180" required value="${escapeHtml(task.title)}"></label>
          <label class="field"><span class="field-label">Due date &amp; time (Kigali)</span><input name="dueAt" type="datetime-local" required value="${escapeHtml(toKigaliInputValue(task.dueAt))}"></label>
          <label class="field"><span class="field-label">Priority</span><select name="priority">${['low','normal','high','urgent'].map(p=>`<option value="${p}" ${task.priority===p?'selected':''}>${priorityLabel(p)}</option>`).join('')}</select></label>
          <label class="field"><span class="field-label">Status</span><select name="status">${['open','in_progress','waiting_customer','waiting_bank','waiting_vehicle','completed','cancelled'].map(s=>`<option value="${s}" ${task.status===s?'selected':''}>${statusLabel(s)}</option>`).join('')}</select></label>
          <label class="field"><span class="field-label">Category</span><select name="category">${['general','call','whatsapp','meeting','showroom_visit','test_drive','financing','documents','vehicle_sourcing','other'].map(c=>`<option value="${c}" ${task.category===c?'selected':''}>${categoryLabel(c)}</option>`).join('')}</select></label>
          ${employeeOptions(task.assignedEmployeeId)}
          <label class="field"><span class="field-label">Details</span><textarea name="description" maxlength="2000" rows="3">${escapeHtml(task.description || '')}</textarea></label>
        `, async (fd) => {
          const iso = fromKigaliInput(fd.get('dueAt'));
          if (!iso) throw new Error('Invalid due date/time');
          const body = { title: fd.get('title'), dueAt: iso, priority: fd.get('priority'), status: fd.get('status'), category: fd.get('category'), description: fd.get('description') || null };
          if (currentSession?.isAdmin && fd.get('employeeId')) body.employeeId = Number(fd.get('employeeId'));
          await api(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
        });
        return;
      }
    } catch (err) {
      showToast(err.message || 'Could not update follow-up', 'error');
    }
  }

  function bind() {
    const root = document.getElementById('view-tasks');
    if (!root || root.dataset.fcBound === 'true') return;
    root.dataset.fcBound = 'true';
    document.getElementById('fcRefresh')?.addEventListener('click', () => { refresh(); loadCustomers().then(fillSelectOptions); });
    document.getElementById('fcTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fc-view]');
      if (!btn) return;
      state.view = btn.dataset.fcView;
      root.querySelectorAll('.fc-tab').forEach(t => t.classList.toggle('active', t.dataset.fcView === state.view));
      loadTasks();
    });
    ['fcSearch','fcEmployeeFilter','fcPriorityFilter','fcCategoryFilter'].forEach(id => {
      const el = document.getElementById(id); if (!el) return;
      const evt = el.tagName === 'SELECT' ? 'change' : 'input';
      let timer = null;
      el.addEventListener(evt, () => { clearTimeout(timer); timer = setTimeout(loadTasks, 250); });
    });
    document.getElementById('fcCreateForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const status = document.getElementById('fcCreateStatus');
      const fd = new FormData(form);
      const dueIso = fromKigaliInput(fd.get('dueAt'));
      if (!dueIso) { if (status) status.textContent = 'Invalid due date/time.'; return; }
      const payload = {
        customerId: Number(fd.get('customerId')),
        title: String(fd.get('title') || '').trim(),
        description: String(fd.get('description') || '').trim() || null,
        dueAt: dueIso,
        priority: fd.get('priority') || 'normal',
        category: fd.get('category') || 'general',
        // status defaults to open on create; use Edit after creation if needed.
      };
      if (currentSession?.isAdmin && fd.get('employeeId')) payload.employeeId = Number(fd.get('employeeId'));
      if (status) status.textContent = 'Saving...';
      try {
        await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
        form.reset();
        if (status) status.textContent = 'Follow-up created.';
        showToast('Follow-up created', 'success');
        await refresh();
      } catch (err) {
        if (status) status.textContent = err.message || 'Could not create follow-up.';
      }
    });
    document.getElementById('fcRows')?.addEventListener('click', async (e) => {
      const actionBtn = e.target.closest('[data-fc-action]');
      if (actionBtn) { await handleAction(actionBtn.dataset.fcAction, actionBtn.dataset.id); return; }
      const custBtn = e.target.closest('[data-fc-open-customer]');
      if (custBtn) {
        const id = custBtn.dataset.fcOpenCustomer;
        // Navigate to customers directory and show detail via hash/query.
        window.__openCustomerId = Number(id);
        window.location.hash = '#/customers';
        setTimeout(() => { if (window.openCustomer360) window.openCustomer360(Number(id)); }, 250);
      }
    });
  }

  window.loadFollowupCenter = async function loadFollowupCenter() {
    bind();
    await Promise.all([loadEmployees(), loadCustomers(), loadSummary()]);
    fillSelectOptions();
    await loadTasks();
  };
})();

