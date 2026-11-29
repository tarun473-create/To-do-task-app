// Reception desk front end. Talks to server.js over /api/*.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { booked: 'Booked', checked_in: 'Checked in', completed: 'Done', no_show: 'No-show', cancelled: 'Cancelled' };
const SOURCE = { voice_agent: 'AI call', phone: 'Phone', reception: 'Desk' };

let info = null;
let viewDate = '';
let lastSig = '';

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { data });
  return data;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }
function prettyTime(t) { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; }
function prettyDate(d) { return new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
const doctorName = (id) => info.doctors.find((d) => d.id === id)?.name || id;

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== 'tab-' + b.dataset.tab; });
  if (b.dataset.tab === 'calls') loadCalls();
}));

// ---------- slot picker (shared by booking form and reschedule dialog) ----------
async function renderSlots({ container, date, doctorId, hidden, ignore, hint }) {
  hidden.value = '';
  if (!date) { container.innerHTML = '<div class="empty">Pick a date</div>'; return; }
  const data = await api(`/api/slots?date=${date}${ignore ? '&ignore=' + ignore : ''}`);
  if (!data.all.length) { container.innerHTML = '<div class="empty">Clinic closed this day</div>'; if (hint) hint.textContent = ''; return; }
  // "Any doctor": a slot is free if at least one doctor is free.
  const docs = doctorId ? data.doctors.filter((d) => d.doctor_id === doctorId) : data.doctors;
  const free = new Set(docs.flatMap((d) => d.free));
  if (hint) hint.textContent = `${free.size} free`;
  container.innerHTML = data.all.map((t) => `<button type="button" class="slot" data-t="${t}" ${free.has(t) ? '' : 'disabled'}>${prettyTime(t)}</button>`).join('');
  container.onclick = (e) => {
    const b = e.target.closest('.slot'); if (!b || b.disabled) return;
    container.querySelectorAll('.slot').forEach((x) => x.classList.toggle('sel', x === b));
    hidden.value = b.dataset.t;
  };
}
const refreshBookSlots = () => renderSlots({ container: $('#slots'), date: $('#book-date').value, doctorId: $('#book-doctor').value, hidden: $('#book-time'), hint: $('#slot-hint') }).catch((e) => toast(e.message));

// ---------- booking ----------
$('#book-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target; const err = $('#book-err'); err.textContent = '';
  const body = Object.fromEntries(new FormData(f));
  if (!body.time) { err.textContent = 'Please pick a time slot.'; return; }
  const fromCall = !!body.from_call; delete body.from_call;
  body.source = fromCall ? 'phone' : 'reception';
  try {
    const { appointment: a } = await api('/api/appointments', { method: 'POST', body });
    if (fromCall) await api('/api/calls', { method: 'POST', body: { caller_name: a.patient_name, phone: a.phone, summary: `Booked ${a.id} with ${doctorName(a.doctor_id)} on ${prettyDate(a.date)} at ${prettyTime(a.time)}${a.reason ? ' — ' + a.reason : ''}`, outcome: 'Booked' } });
    toast(`Booked ${a.patient_name} · ${prettyDate(a.date)} ${prettyTime(a.time)} with ${doctorName(a.doctor_id)} (${a.id})`);
    const keep = { doctor_id: f.doctor_id.value, date: f.date.value };
    f.reset(); f.doctor_id.value = keep.doctor_id; f.date.value = keep.date;
    viewDate = a.date; $('#view-date').value = a.date;
    await Promise.all([refreshBookSlots(), loadAppointments(true)]);
  } catch (ex) { err.textContent = ex.message; refreshBookSlots(); }
});
$('#book-date').addEventListener('change', refreshBookSlots);
$('#book-doctor').addEventListener('change', refreshBookSlots);

// ---------- schedule ----------
async function loadAppointments(force) {
  const q = $('#search').value.trim();
  const { appointments } = await api(q ? `/api/appointments?q=${encodeURIComponent(q)}` : `/api/appointments?date=${viewDate}`);
  const doc = $('#filter-doctor').value;
  const list = appointments.filter((a) => !doc || a.doctor_id === doc);
  const sig = JSON.stringify([q, doc, viewDate, list.map((a) => a.id + a.status + a.updated_at)]);
  if (!force && sig === lastSig) return;
  lastSig = sig;
  renderStats(q ? null : appointments);
  const el = $('#appt-list');
  if (!list.length) { el.innerHTML = `<div class="empty-state">${q ? 'No matching appointments.' : 'No appointments on this day yet.'}</div>`; return; }
  el.innerHTML = list.map((a) => `
    <div class="appt ${a.status}" data-id="${a.id}">
      <div class="time">${prettyTime(a.time)}${q ? `<small>${prettyDate(a.date)}</small>` : ''}</div>
      <div>
        <div class="who">${esc(a.patient_name)}${a.age ? ` <span class="muted small">(${esc(a.age)})</span>` : ''}
          <span class="pill st-${a.status}">${STATUS[a.status]}</span><span class="pill src-${a.source}">${SOURCE[a.source] || a.source}</span></div>
        <div class="meta">📞 <a href="tel:${esc(a.phone)}">${esc(a.phone)}</a> · ${esc(doctorName(a.doctor_id))} · #${a.id}${a.reason ? ' · ' + esc(a.reason) : ''}${a.notes ? `<br>📝 ${esc(a.notes)}` : ''}</div>
      </div>
      <div class="actions">${actionsFor(a)}</div>
    </div>`).join('');
}
function actionsFor(a) {
  const b = (act, label, cls = '') => `<button class="btn sm ${cls}" data-act="${act}">${label}</button>`;
  if (a.status === 'booked') return b('checked_in', 'Check in') + b('reschedule', 'Reschedule') + b('no_show', 'No-show') + b('cancelled', 'Cancel', 'danger');
  if (a.status === 'checked_in') return b('completed', 'Mark done') + b('booked', 'Undo');
  if (a.status === 'cancelled') return b('reschedule', 'Rebook');
  return b('booked', 'Undo');
}
function renderStats(list) {
  const el = $('#stats');
  if (!list) { el.innerHTML = ''; return; }
  const c = (s) => list.filter((a) => a.status === s).length;
  const active = list.filter((a) => a.status !== 'cancelled');
  el.innerHTML = [
    [active.length, `Appointments · ${viewDate === info.today ? 'today' : prettyDate(viewDate)}`],
    [c('booked'), 'Waiting to arrive'], [c('checked_in'), 'In clinic'], [c('completed'), 'Seen'],
    [list.filter((a) => a.source === 'voice_agent' && a.status !== 'cancelled').length, 'Booked by AI agent'],
  ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join('');
}
$('#appt-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]'); if (!btn) return;
  const id = btn.closest('.appt').dataset.id; const act = btn.dataset.act;
  if (act === 'reschedule') return openEdit(id);
  if (act === 'cancelled' && !confirm('Cancel this appointment?')) return;
  try { await api(`/api/appointments/${id}`, { method: 'PATCH', body: { status: act } }); toast(`#${id}: ${STATUS[act]}`); await loadAppointments(true); refreshBookSlots(); }
  catch (ex) { toast(ex.message); }
});
const setView = (d) => { viewDate = d; $('#view-date').value = d; $('#search').value = ''; loadAppointments(true); };
$('#view-date').addEventListener('change', (e) => e.target.value && setView(e.target.value));
$('#prev-day').addEventListener('click', () => setView(addDays(viewDate, -1)));
$('#next-day').addEventListener('click', () => setView(addDays(viewDate, 1)));
$('#go-today').addEventListener('click', () => setView(info.today));
$('#filter-doctor').addEventListener('change', () => loadAppointments(true));
let st; $('#search').addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => loadAppointments(true), 250); });

// ---------- reschedule dialog ----------
let editing = null;
async function openEdit(id) {
  const { appointments } = await api(`/api/appointments?q=${encodeURIComponent(id)}`);
  editing = appointments.find((a) => a.id === id); if (!editing) return;
  $('#edit-title').textContent = `${editing.patient_name} · #${id}`;
  $('#edit-doctor').value = editing.doctor_id;
  $('#edit-date').value = editing.date < info.today ? info.today : editing.date;
  $('#edit-notes').value = editing.notes || '';
  $('#edit-err').textContent = '';
  await refreshEditSlots();
  $('#edit-dialog').showModal();
}
const refreshEditSlots = () => renderSlots({ container: $('#edit-slots'), date: $('#edit-date').value, doctorId: $('#edit-doctor').value, hidden: $('#edit-time'), ignore: editing?.id });
$('#edit-date').addEventListener('change', refreshEditSlots);
$('#edit-doctor').addEventListener('change', refreshEditSlots);
$('#edit-save').addEventListener('click', async (e) => {
  e.preventDefault();
  const time = $('#edit-time').value;
  if (!time) { $('#edit-err').textContent = 'Pick a new time slot.'; return; }
  try {
    const { appointment: a } = await api(`/api/appointments/${editing.id}`, { method: 'PATCH', body: { doctor_id: $('#edit-doctor').value, date: $('#edit-date').value, time, notes: $('#edit-notes').value } });
    $('#edit-dialog').close();
    toast(`Moved to ${prettyDate(a.date)} ${prettyTime(a.time)}`);
    setView(a.date); refreshBookSlots();
  } catch (ex) { $('#edit-err').textContent = ex.message; refreshEditSlots(); }
});

// ---------- calls ----------
async function loadCalls() {
  const { calls } = await api('/api/calls');
  $('#call-list').innerHTML = calls.length ? calls.map((c) => `
    <div class="call">
      <div><b>${esc(c.caller_name || 'Unknown caller')}</b> ${c.phone ? `· <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}
        <span class="pill src-${c.source}">${SOURCE[c.source] || c.source}</span>${c.outcome ? `<span class="pill st-booked">${esc(c.outcome)}</span>` : ''}</div>
      <div class="muted small">${new Date(c.at).toLocaleString('en-GB', { timeZone: info.timezone, dateStyle: 'medium', timeStyle: 'short' })}${c.duration_secs ? ` · ${Math.round(c.duration_secs / 60 * 10) / 10} min` : ''}</div>
      ${c.summary ? `<div>${esc(c.summary)}</div>` : ''}
      ${c.transcript?.length ? `<details><summary>Transcript</summary><div class="transcript">${c.transcript.map((t) => `<p><b>${t.role === 'agent' ? 'Receptionist' : 'Caller'}:</b> ${esc(t.message)}</p>`).join('')}</div></details>` : ''}
    </div>`).join('') : '<div class="empty-state">No calls logged yet.</div>';
}
$('#call-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/calls', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); toast('Call saved'); loadCalls(); }
  catch (ex) { toast(ex.message); }
});

// ---------- voice agent tab ----------
function renderAgentTab() {
  const base = location.origin;
  $('#base-url').textContent = base;
  const tools = [
    ['get_clinic_info', 'GET', '/api/agent/clinic-info', "Today's date, opening hours, doctors"],
    ['check_availability', 'POST', '/api/agent/check-availability', 'Free slots for a date (and optional doctor)'],
    ['book_appointment', 'POST', '/api/agent/book', 'Book a slot'],
    ['find_appointment', 'POST', '/api/agent/find', "Look up a caller's upcoming bookings by phone"],
    ['cancel_appointment', 'POST', '/api/agent/cancel', 'Cancel a booking'],
    ['reschedule_appointment', 'POST', '/api/agent/reschedule', 'Move a booking'],
    ['log_call_note', 'POST', '/api/agent/log-call', 'Leave a message / call-back note for staff'],
  ];
  $('#tool-rows').innerHTML = tools.map(([n, m, p, d]) => `<tr><td><code>${n}</code></td><td>${m} <code>${esc(base + p)}</code></td><td>${d}</td></tr>`).join('');
  $('#key-note').innerHTML = info.agent_key_set
    ? '🔒 Tools are protected: add header <code>X-Api-Key</code> with your <code>AGENT_API_KEY</code> to each tool in ElevenLabs.'
    : '⚠️ <b>AGENT_API_KEY is not set</b>, so anyone with the URL can use the tools. Set it in <code>.env</code> before going live.';
  if (info.agent_id) {
    $('#agent-widget-wrap').innerHTML = `<p class="small muted">Test your agent here — click the widget and talk:</p><elevenlabs-convai agent-id="${esc(info.agent_id)}"></elevenlabs-convai>`;
    const s = document.createElement('script'); s.src = 'https://unpkg.com/@elevenlabs/convai-widget-embed'; s.async = true; document.body.appendChild(s);
  } else {
    $('#agent-widget-wrap').innerHTML = '<p class="small muted">Set <code>ELEVENLABS_AGENT_ID</code> in <code>.env</code> to show a "talk to the receptionist" test widget here.</p>';
  }
}

// ---------- boot ----------
function tickClock() {
  const now = new Date();
  $('#today-label').textContent = now.toLocaleDateString('en-GB', { timeZone: info.timezone, weekday: 'long', day: 'numeric', month: 'long' });
  $('#now-label').textContent = now.toLocaleTimeString('en-GB', { timeZone: info.timezone, hour: '2-digit', minute: '2-digit' });
}
(async function boot() {
  info = await api('/api/info');
  $('#clinic-sub').textContent = `Reception desk · ${info.clinic.address} · ${info.clinic.phone}`;
  const opts = info.doctors.map((d) => `<option value="${d.id}">${esc(d.name)} — ${esc(d.specialty)}</option>`).join('');
  $('#book-doctor').innerHTML = `<option value="">Any available doctor</option>${opts}`;
  $('#edit-doctor').innerHTML = opts;
  $('#filter-doctor').innerHTML = `<option value="">All doctors</option>${opts}`;
  viewDate = info.today;
  $('#view-date').value = info.today;
  $('#book-date').value = info.today; $('#book-date').min = info.today; $('#edit-date').min = info.today;
  tickClock(); setInterval(tickClock, 15000);
  renderAgentTab();
  await Promise.all([loadAppointments(true), refreshBookSlots()]);
  // Live refresh so bookings made by the voice agent appear on their own.
  setInterval(() => { if (!document.hidden) { loadAppointments().catch(() => {}); if (!$('#tab-calls').hidden) loadCalls().catch(() => {}); } }, 5000);
})().catch((e) => { document.body.insertAdjacentHTML('afterbegin', `<p style="color:red;padding:12px">Could not load: ${esc(e.message)}</p>`); });
