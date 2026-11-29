// Ba Ba Black Sheep Clinic — appointment desk + ElevenLabs voice-agent tools.
// No dependencies: Node's built-in http, crypto and fs only. Data lives in data/db.json.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- config ----------
loadDotEnv(path.join(__dirname, '.env'));
const PORT = Number(process.env.PORT || 3000);
const TZ = process.env.CLINIC_TZ || 'Asia/Kolkata';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const AGENT_API_KEY = process.env.AGENT_API_KEY || '';
const AGENT_ID = process.env.ELEVENLABS_AGENT_ID || '';
const WEBHOOK_SECRET = process.env.ELEVENLABS_WEBHOOK_SECRET || '';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const CLINIC = {
  name: 'Ba Ba Black Sheep Clinic',
  phone: '+91 98765 43210',
  address: '12 Meadow Lane, Green Park',
  slotMinutes: 30,
  // 0 = Sunday … 6 = Saturday. Closed days have no entry.
  hours: {
    1: [['09:00', '13:00'], ['14:00', '18:00']],
    2: [['09:00', '13:00'], ['14:00', '18:00']],
    3: [['09:00', '13:00'], ['14:00', '18:00']],
    4: [['09:00', '13:00'], ['14:00', '18:00']],
    5: [['09:00', '13:00'], ['14:00', '18:00']],
    6: [['09:00', '13:00']],
  },
};
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const DEFAULT_DOCTORS = [
  { id: 'dr-mehta', name: 'Dr. Asha Mehta', specialty: 'Paediatrics (child specialist)' },
  { id: 'dr-kapoor', name: 'Dr. Rohan Kapoor', specialty: 'General Physician' },
  { id: 'dr-iyer', name: 'Dr. Neha Iyer', specialty: 'Dentist' },
];

// ---------- storage ----------
let db = loadDb();
function loadDb() {
  try {
    const d = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    d.doctors ||= DEFAULT_DOCTORS; d.appointments ||= []; d.calls ||= []; d.seq ||= 1000;
    return d;
  } catch {
    return { doctors: DEFAULT_DOCTORS, appointments: [], calls: [], seq: 1000 };
  }
}
function saveDb() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
function nextId(prefix) { db.seq += 1; return `${prefix}${db.seq}`; }

// ---------- date / time helpers (all in clinic time zone, as plain strings) ----------
function nowParts() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
const weekday = (date) => new Date(date + 'T00:00:00Z').getUTCDay();
function prettyDate(date) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
function prettyTime(t) {
  const m = toMin(t); const h = Math.floor(m / 60); const mm = m % 60;
  return `${((h + 11) % 12) + 1}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

// Accepts 2026-12-01, 01/12/2026 (day first), "today", "tomorrow", "day after tomorrow", weekday names.
function parseDate(input) {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  const today = nowParts().date;
  if (s === 'today') return today;
  if (s === 'tomorrow') return addDays(today, 1);
  if (s === 'day after tomorrow') return addDays(today, 2);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) return validDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  const wd = DAY_NAMES.findIndex((d) => s.replace(/^(next|this|coming)\s+/, '') === d.toLowerCase());
  if (wd >= 0) { let d = addDays(today, 1); while (weekday(d) !== wd) d = addDays(d, 1); return d; }
  return null;
}
function validDate(y, mo, d) {
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dt = new Date(iso + 'T00:00:00Z');
  return !isNaN(dt) && dt.toISOString().slice(0, 10) === iso ? iso : null;
}
// Accepts 10:30, 1030, 10.30, 10:30 AM, 3 pm, 15:00, "noon".
function parseTime(input) {
  if (!input) return null;
  let s = String(input).trim().toLowerCase().replace(/\s+/g, ' ');
  if (s === 'noon') return '12:00';
  const m = s.match(/^(\d{1,2})(?:[:.]?(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  let h = +m[1]; const mm = m[2] ? +m[2] : 0; const ap = m[3] ? m[3][0] : null;
  if (mm > 59 || h > 23) return null;
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  // Clinic hours are 9–6: a bare "3" or "4:30" means afternoon.
  if (!ap && h >= 1 && h <= 7) h += 12;
  return fromMin(h * 60 + mm);
}
const digits = (p) => String(p || '').replace(/\D/g, '');
const samePhone = (a, b) => { const x = digits(a), y = digits(b); return x.length >= 6 && y.length >= 6 && x.slice(-10) === y.slice(-10); };

// ---------- scheduling ----------
function daySlots(date) {
  const ranges = CLINIC.hours[weekday(date)] || [];
  const out = [];
  for (const [a, b] of ranges) for (let m = toMin(a); m + CLINIC.slotMinutes <= toMin(b); m += CLINIC.slotMinutes) out.push(fromMin(m));
  return out;
}
const isActive = (a) => a.status !== 'cancelled';
function freeSlots(date, doctorId, ignoreApptId) {
  const now = nowParts();
  const taken = new Set(db.appointments.filter((a) => isActive(a) && a.date === date && a.doctor_id === doctorId && a.id !== ignoreApptId).map((a) => a.time));
  return daySlots(date).filter((t) => !taken.has(t) && (date > now.date || (date === now.date && toMin(t) > toMin(now.time))));
}
function findDoctor(q) {
  if (!q) return null;
  const s = String(q).toLowerCase().replace(/^dr\.?\s*/, '').trim();
  if (!s || /^(any|anyone|no preference|whoever|first available)/.test(s)) return null;
  return db.doctors.find((d) => d.id === q) ||
    db.doctors.find((d) => d.name.toLowerCase().replace(/^dr\.?\s*/, '').includes(s)) ||
    db.doctors.find((d) => s.split(/\s+/).some((w) => w.length > 2 && d.name.toLowerCase().includes(w))) ||
    db.doctors.find((d) => d.specialty.toLowerCase().includes(s)) ||
    db.doctors.find((d) => (/child|kid|baby|paed|ped/.test(s) && /paed/i.test(d.specialty)) || (/teeth|tooth|dental/.test(s) && /dent/i.test(d.specialty)) || (/fever|cold|general|adult/.test(s) && /general/i.test(d.specialty))) ||
    undefined; // undefined = asked for someone we don't have
}
const doctorById = (id) => db.doctors.find((d) => d.id === id);
function describe(a) {
  const d = doctorById(a.doctor_id);
  return `${a.patient_name} with ${d ? d.name : 'the doctor'} on ${prettyDate(a.date)} at ${prettyTime(a.time)} (booking number ${a.id})`;
}

// Core operations — used by the dashboard API and by the voice-agent tools alike.
class ApiError extends Error { constructor(msg, status = 400, extra = {}) { super(msg); this.status = status; this.extra = extra; } }

function bookAppointment(input, source) {
  const patient_name = String(input.patient_name || '').trim();
  const phone = String(input.phone || '').trim();
  if (!patient_name) throw new ApiError("Patient's name is required.");
  if (digits(phone).length < 6) throw new ApiError('A valid phone number is required.');
  const date = parseDate(input.date);
  if (!date) throw new ApiError('Please give a valid date, for example 2026-12-01 or "tomorrow".');
  const time = parseTime(input.time);
  if (!time) throw new ApiError('Please give a valid time, for example 10:30 AM.');
  if (!daySlots(date).length) throw new ApiError(`The clinic is closed on ${DAY_NAMES[weekday(date)]}s.`, 409);
  if (!daySlots(date).includes(time)) throw new ApiError(`${prettyTime(time)} is not a bookable slot. Slots are every ${CLINIC.slotMinutes} minutes during opening hours: ${hoursText(date)}.`, 409);

  let doctor = findDoctor(input.doctor_id || input.doctor);
  if (doctor === undefined) throw new ApiError(`We don't have that doctor. Our doctors are: ${db.doctors.map((d) => `${d.name} (${d.specialty})`).join(', ')}.`);
  if (!doctor) doctor = db.doctors.find((d) => freeSlots(date, d.id).includes(time));
  if (!doctor || !freeSlots(date, doctor.id).includes(time)) {
    const alt = doctor ? freeSlots(date, doctor.id) : [];
    throw new ApiError(`${prettyTime(time)} on ${prettyDate(date)} is not available${doctor ? ' with ' + doctor.name : ''}.` +
      (alt.length ? ` Free times that day: ${alt.slice(0, 6).map(prettyTime).join(', ')}.` : ' There are no free times that day.'), 409, { available_times: alt });
  }
  const appt = {
    id: nextId('A'), patient_name, phone, age: input.age ? String(input.age).trim() : '',
    reason: String(input.reason || '').trim(), doctor_id: doctor.id, date, time,
    status: 'booked', source: source || 'reception', notes: String(input.notes || '').trim(),
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  db.appointments.push(appt); saveDb();
  return appt;
}
function updateAppointment(id, changes) {
  const a = db.appointments.find((x) => x.id === id);
  if (!a) throw new ApiError('Appointment not found.', 404);
  if (changes.date || changes.time || changes.doctor_id) {
    const date = changes.date ? parseDate(changes.date) : a.date;
    const time = changes.time ? parseTime(changes.time) : a.time;
    const doc = changes.doctor_id ? findDoctor(changes.doctor_id) : doctorById(a.doctor_id);
    if (!date) throw new ApiError('Invalid date.');
    if (!time) throw new ApiError('Invalid time.');
    if (!doc) throw new ApiError('Unknown doctor.');
    const free = freeSlots(date, doc.id, a.id);
    if (!free.includes(time)) throw new ApiError(`${prettyTime(time)} on ${prettyDate(date)} is not available with ${doc.name}.` + (free.length ? ` Free times: ${free.slice(0, 6).map(prettyTime).join(', ')}.` : ' No free times that day.'), 409, { available_times: free });
    Object.assign(a, { date, time, doctor_id: doc.id });
    if (a.status === 'cancelled') a.status = 'booked';
  }
  if (changes.status) {
    if (!['booked', 'checked_in', 'completed', 'no_show', 'cancelled'].includes(changes.status)) throw new ApiError('Invalid status.');
    a.status = changes.status;
  }
  for (const k of ['patient_name', 'phone', 'age', 'reason', 'notes']) if (changes[k] !== undefined) a[k] = String(changes[k]).trim();
  a.updated_at = new Date().toISOString(); saveDb();
  return a;
}
function hoursText(date) {
  const r = CLINIC.hours[weekday(date)];
  return r ? r.map(([a, b]) => `${prettyTime(a)} to ${prettyTime(b)}`).join(' and ') : 'closed';
}
function weeklyHoursText() {
  return [1, 2, 3, 4, 5, 6, 0].map((d) => `${DAY_NAMES[d]}: ${CLINIC.hours[d] ? CLINIC.hours[d].map(([a, b]) => `${prettyTime(a)}–${prettyTime(b)}`).join(', ') : 'closed'}`).join('; ');
}
function upcomingFor(phone) {
  const now = nowParts();
  return db.appointments.filter((a) => samePhone(a.phone, phone) && ['booked', 'checked_in'].includes(a.status) && (a.date > now.date || (a.date === now.date && a.time >= now.time)))
    .sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
}

// ---------- voice agent tools (ElevenLabs server tools) ----------
// Each returns { ok, message, ...data }. "message" is a sentence the agent can read out.
const agentTools = {
  'clinic-info': () => {
    const now = nowParts();
    return {
      ok: true, clinic: CLINIC.name, today: now.date, today_spoken: prettyDate(now.date), current_time: prettyTime(now.time), timezone: TZ,
      address: CLINIC.address, phone: CLINIC.phone, slot_minutes: CLINIC.slotMinutes, opening_hours: weeklyHoursText(),
      doctors: db.doctors.map((d) => ({ id: d.id, name: d.name, specialty: d.specialty })),
      message: `Today is ${prettyDate(now.date)}, ${prettyTime(now.time)}. Opening hours: ${weeklyHoursText()}. Doctors: ${db.doctors.map((d) => `${d.name}, ${d.specialty}`).join('; ')}.`,
    };
  },
  'check-availability': (b) => {
    const date = parseDate(b.date);
    if (!date) return { ok: false, message: 'I need a date, for example 2026-12-01 or "tomorrow".' };
    if (date < nowParts().date) return { ok: false, message: 'That date is in the past.' };
    const doc = findDoctor(b.doctor);
    if (doc === undefined) return { ok: false, message: `We don't have that doctor. Our doctors are ${db.doctors.map((d) => `${d.name} (${d.specialty})`).join(', ')}.` };
    if (!daySlots(date).length) {
      let n = date; do { n = addDays(n, 1); } while (!daySlots(n).length);
      return { ok: true, date, available: [], message: `The clinic is closed on ${prettyDate(date)}. The next open day is ${prettyDate(n)}.` };
    }
    const docs = doc ? [doc] : db.doctors;
    const available = docs.map((d) => ({ doctor_id: d.id, doctor: d.name, specialty: d.specialty, times: freeSlots(date, d.id) }));
    const parts = available.map((x) => x.times.length ? `${x.doctor}: ${x.times.slice(0, 8).map(prettyTime).join(', ')}${x.times.length > 8 ? ` and ${x.times.length - 8} more` : ''}` : `${x.doctor}: fully booked`);
    return { ok: true, date, date_spoken: prettyDate(date), available, message: `Free times on ${prettyDate(date)} — ${parts.join('. ')}.` };
  },
  'book': (b) => {
    const a = bookAppointment(b, 'voice_agent');
    return { ok: true, appointment: a, message: `Booked: ${describe(a)}.` };
  },
  'find': (b) => {
    if (digits(b.phone).length < 6) return { ok: false, message: 'I need the phone number the appointment was booked with.' };
    const list = upcomingFor(b.phone);
    return { ok: true, appointments: list, message: list.length ? `Upcoming appointments: ${list.map(describe).join('; ')}.` : 'There are no upcoming appointments for that phone number.' };
  },
  'cancel': (b) => {
    const list = upcomingFor(b.phone);
    const a = b.appointment_id ? list.find((x) => x.id.toLowerCase() === String(b.appointment_id).trim().toLowerCase()) : list.length === 1 ? list[0] : null;
    if (!a) return { ok: false, appointments: list, message: list.length ? `Which one should I cancel? ${list.map(describe).join('; ')}.` : 'I could not find an upcoming appointment for that phone number.' };
    updateAppointment(a.id, { status: 'cancelled', notes: [a.notes, b.reason ? `Cancelled by caller: ${b.reason}` : 'Cancelled by caller'].filter(Boolean).join(' | ') });
    return { ok: true, appointment: a, message: `Cancelled: ${describe(a)}.` };
  },
  'reschedule': (b) => {
    const list = upcomingFor(b.phone);
    const a = b.appointment_id ? list.find((x) => x.id.toLowerCase() === String(b.appointment_id).trim().toLowerCase()) : list.length === 1 ? list[0] : null;
    if (!a) return { ok: false, appointments: list, message: list.length ? `Which appointment should I move? ${list.map(describe).join('; ')}.` : 'I could not find an upcoming appointment for that phone number.' };
    const ch = { date: b.new_date || a.date, time: b.new_time || a.time };
    if (b.doctor) { const d = findDoctor(b.doctor); if (d) ch.doctor_id = d.id; }
    updateAppointment(a.id, ch);
    return { ok: true, appointment: a, message: `Moved. New appointment: ${describe(a)}.` };
  },
  'log-call': (b) => {
    const c = addCall({ caller_name: b.caller_name, phone: b.phone, summary: b.summary, outcome: b.outcome, source: 'voice_agent' });
    return { ok: true, call_id: c.id, message: 'Call note saved for the reception team.' };
  },
};
function addCall(c) {
  const call = {
    id: nextId('C'), at: c.at || new Date().toISOString(), caller_name: String(c.caller_name || '').trim(), phone: String(c.phone || '').trim(),
    summary: String(c.summary || '').trim(), outcome: String(c.outcome || '').trim(), source: c.source || 'reception',
    duration_secs: c.duration_secs || null, transcript: c.transcript || null, conversation_id: c.conversation_id || null,
  };
  db.calls.unshift(call); db.calls = db.calls.slice(0, 1000); saveDb();
  return call;
}

// ElevenLabs post-call webhook (type "post_call_transcription").
function handlePostCall(body) {
  const d = body.data || body;
  const a = d.analysis || {};
  const meta = d.metadata || {};
  const dyn = (d.conversation_initiation_client_data || {}).dynamic_variables || {};
  const phone = dyn.system__caller_id || meta.phone_call?.external_number || '';
  const dc = a.data_collection_results || {};
  const val = (k) => (dc[k] && dc[k].value) || '';
  const transcript = Array.isArray(d.transcript) ? d.transcript.filter((t) => t.message).map((t) => ({ role: t.role, message: t.message })) : null;
  return addCall({
    caller_name: val('patient_name') || val('caller_name'), phone: phone || val('phone'),
    summary: a.transcript_summary || '', outcome: a.call_successful || '', source: 'voice_agent',
    duration_secs: meta.call_duration_secs || null, transcript, conversation_id: d.conversation_id || null,
    at: meta.start_time_unix_secs ? new Date(meta.start_time_unix_secs * 1000).toISOString() : undefined,
  });
}
function verifyElevenLabsSignature(raw, header) {
  if (!WEBHOOK_SECRET) return true;
  if (!header) return false;
  const parts = Object.fromEntries(String(header).split(',').map((p) => p.split('=')));
  const t = parts.t; const sig = parts.v0;
  if (!t || !sig || Math.abs(Date.now() / 1000 - Number(t)) > 30 * 60) return false;
  const expect = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
  return sig.length === expect.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect));
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 2e6) { reject(new ApiError('Body too large', 413)); req.destroy(); } });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}
function parseJson(raw) {
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new ApiError('Body must be JSON.'); }
}
function safeEqual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
function isReceptionAuthed(req) {
  if (!ADMIN_PASSWORD) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [, pass] = Buffer.from(h.slice(6), 'base64').toString().split(/:(.*)/s);
  return safeEqual(pass || '', ADMIN_PASSWORD);
}
function isAgentAuthed(req, url) {
  if (!AGENT_API_KEY) return true;
  const key = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('key');
  return !!key && safeEqual(key, AGENT_API_KEY);
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const method = req.method;

  if (p === '/health') return send(res, 200, { ok: true });

  // Voice agent tools: GET or POST /api/agent/<tool>. Params from JSON body and/or query string.
  if (p.startsWith('/api/agent/')) {
    if (!isAgentAuthed(req, url)) return send(res, 401, { ok: false, message: 'Unauthorised: wrong or missing X-Api-Key.' });
    const tool = agentTools[p.slice('/api/agent/'.length)];
    if (!tool) return send(res, 404, { ok: false, message: 'Unknown tool.' });
    const body = { ...Object.fromEntries(url.searchParams), ...(method === 'POST' ? parseJson(await readBody(req)) : {}) };
    delete body.key;
    try { return send(res, 200, tool(body)); } catch (e) {
      if (e instanceof ApiError) return send(res, 200, { ok: false, message: e.message, ...e.extra }); // 200 so the agent reads the message
      throw e;
    }
  }

  if (p === '/api/elevenlabs/post-call' && method === 'POST') {
    const raw = await readBody(req);
    if (!verifyElevenLabsSignature(raw, req.headers['elevenlabs-signature'])) return send(res, 401, { ok: false, error: 'Bad signature' });
    const body = parseJson(raw);
    if (body.type && body.type !== 'post_call_transcription') return send(res, 200, { ok: true, ignored: body.type });
    const call = handlePostCall(body);
    return send(res, 200, { ok: true, call_id: call.id });
  }

  // Everything else is the receptionist dashboard.
  if (!isReceptionAuthed(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Reception desk"', 'Content-Type': 'text/plain' });
    return res.end('Reception login required');
  }

  if (p.startsWith('/api/')) {
    const body = ['POST', 'PATCH', 'PUT'].includes(method) ? parseJson(await readBody(req)) : {};
    if (p === '/api/info' && method === 'GET') {
      const now = nowParts();
      return send(res, 200, { clinic: CLINIC, day_names: DAY_NAMES, today: now.date, now: now.time, timezone: TZ, agent_id: AGENT_ID, doctors: db.doctors, agent_key_set: !!AGENT_API_KEY });
    }
    if (p === '/api/slots' && method === 'GET') {
      const date = parseDate(url.searchParams.get('date'));
      if (!date) throw new ApiError('Invalid date');
      const ignore = url.searchParams.get('ignore') || undefined;
      return send(res, 200, { date, all: daySlots(date), doctors: db.doctors.map((d) => ({ doctor_id: d.id, free: freeSlots(date, d.id, ignore) })) });
    }
    if (p === '/api/appointments' && method === 'GET') {
      let list = db.appointments;
      const date = url.searchParams.get('date'); const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      if (date) list = list.filter((a) => a.date === date);
      if (q) list = list.filter((a) => samePhone(a.phone, q) || digits(a.phone).includes(digits(q) || '\u0000') || a.patient_name.toLowerCase().includes(q) || a.id.toLowerCase() === q);
      list = [...list].sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
      return send(res, 200, { appointments: list });
    }
    if (p === '/api/appointments' && method === 'POST') return send(res, 201, { appointment: bookAppointment(body, body.source === 'phone' ? 'phone' : 'reception') });
    const m = p.match(/^\/api\/appointments\/([\w-]+)$/);
    if (m && method === 'PATCH') return send(res, 200, { appointment: updateAppointment(m[1], body) });
    if (p === '/api/calls' && method === 'GET') return send(res, 200, { calls: db.calls.slice(0, 200) });
    if (p === '/api/calls' && method === 'POST') return send(res, 201, { call: addCall({ ...body, source: 'reception' }) });
    return send(res, 404, { error: 'Not found' });
  }

  // Static files
  if (method !== 'GET' && method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
  const file = path.normalize(path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    if (e instanceof ApiError) return send(res, e.status, { error: e.message, ...e.extra });
    console.error(e);
    send(res, 500, { error: 'Server error' });
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`${CLINIC.name} desk running on http://localhost:${PORT}  (time zone ${TZ})`);
    if (!AGENT_API_KEY) console.log('  ! AGENT_API_KEY is not set: the /api/agent/* tools are open to anyone with the URL.');
    if (!ADMIN_PASSWORD) console.log('  ! ADMIN_PASSWORD is not set: the reception dashboard has no login.');
  });
}
module.exports = { server, parseDate, parseTime };
