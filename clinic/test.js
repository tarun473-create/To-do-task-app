// Smoke test: starts the server on a random port with a throwaway database and exercises the API.
const assert = require('assert');
const os = require('os'); const path = require('path'); const fs = require('fs');
process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-')), 'db.json');
process.env.AGENT_API_KEY = 'test-key';
process.env.ADMIN_PASSWORD = '';
const { server, parseDate, parseTime } = require('./server');

(async () => {
  assert.strictEqual(parseTime('3 pm'), '15:00');
  assert.strictEqual(parseTime('10:30 AM'), '10:30');
  assert.strictEqual(parseTime('4:30'), '16:30');
  assert.strictEqual(parseTime('12 pm'), '12:00');
  assert.strictEqual(parseDate('2026-12-01'), '2026-12-01');
  assert.strictEqual(parseDate('31/12/2026'), '2026-12-31');
  assert.strictEqual(parseDate('2026-02-30'), null);

  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (p, body, headers = { 'X-Api-Key': 'test-key' }) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };

  assert.strictEqual((await call('/api/agent/clinic-info', null, {})).status, 401, 'tools need the key');
  const info = (await call('/api/agent/clinic-info')).json;
  assert.ok(info.ok && info.today && info.doctors.length === 3);

  // Find the next Monday (always open 9–1, 2–6).
  let d = new Date(info.today + 'T00:00:00Z');
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 1);
  const mon = d.toISOString().slice(0, 10);

  const av = (await call('/api/agent/check-availability', { date: mon, doctor: 'child specialist' })).json;
  assert.ok(av.ok && av.available.length === 1 && av.available[0].times.includes('10:30'), JSON.stringify(av));

  const b1 = (await call('/api/agent/book', { patient_name: 'Aarav Sharma', phone: '+91 98765 11111', date: mon, time: '10:30 AM', doctor: 'Dr. Mehta', age: '5', reason: 'Fever' })).json;
  assert.ok(b1.ok, JSON.stringify(b1));
  const dup = (await call('/api/agent/book', { patient_name: 'Someone', phone: '9999999999', date: mon, time: '10:30', doctor: 'Mehta' })).json;
  assert.ok(!dup.ok && dup.available_times.length > 0, 'double booking refused with alternatives');
  const any = (await call('/api/agent/book', { patient_name: 'Riya', phone: '9999999999', date: mon, time: '10:30' })).json;
  assert.ok(any.ok && any.appointment.doctor_id !== 'dr-mehta', 'any doctor picks a free one');
  const lunch = (await call('/api/agent/book', { patient_name: 'X', phone: '9999999999', date: mon, time: '1:30 PM' })).json;
  assert.ok(!lunch.ok, 'lunch break not bookable');

  const found = (await call('/api/agent/find', { phone: '9876511111' })).json;
  assert.strictEqual(found.appointments.length, 1);
  const moved = (await call('/api/agent/reschedule', { phone: '98765 11111', new_date: mon, new_time: '4 pm' })).json;
  assert.ok(moved.ok && moved.appointment.time === '16:00', JSON.stringify(moved));
  const cancelled = (await call('/api/agent/cancel', { phone: '9876511111' })).json;
  assert.ok(cancelled.ok && cancelled.appointment.status === 'cancelled');

  const sun = new Date(d); sun.setUTCDate(sun.getUTCDate() + 6);
  const closed = (await call('/api/agent/check-availability', { date: sun.toISOString().slice(0, 10) })).json;
  assert.ok(/closed/.test(closed.message));

  // Dashboard API + post-call webhook
  const list = (await call(`/api/appointments?date=${mon}`, null, {})).json;
  assert.strictEqual(list.appointments.length, 2);
  const pc = await call('/api/elevenlabs/post-call', { type: 'post_call_transcription', data: { conversation_id: 'c1', transcript: [{ role: 'agent', message: 'Hello' }], metadata: { call_duration_secs: 42 }, analysis: { transcript_summary: 'Booked a visit', call_successful: 'success' } } }, {});
  assert.ok(pc.json.ok);
  const calls = (await call('/api/calls', null, {})).json.calls;
  assert.strictEqual(calls[0].summary, 'Booked a visit');

  console.log('All tests passed');
  server.close();
})().catch((e) => { console.error(e); process.exit(1); });
