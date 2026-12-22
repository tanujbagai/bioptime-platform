/* Onboarding is held to the profile's rules (review of 19 December 2026, HC-A-03 and HC-A-04): POST /me/onboarding
   accepts and refuses the same values as the routes that change the same things later (PATCH /me/profile for the
   profile and goals steps, POST /me/consents for the consents step), drops keys a step does not know, and stores
   nothing when it refuses. Every value the phone app and the portal send is still accepted (the option lists below are
   copied from apps/mobile/src/flow/onboarding/quizSteps.ts and apps/dashboard/src/pages/client/Welcome.tsx). A date of
   birth stored before these rules does not break the coach's pages, and never reaches the laboratory: a booking is
   refused as it is without a date of birth. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, DEMO, DEMO_PASSWORDS, userId, type Client } from '../helpers.js';
import { addDays } from '../../src/lib/time.js';

let h: Awaited<ReturnType<typeof makeApp>>;
before(async () => { h = await makeApp(); });
after(async () => { await h.app.close(); h.db.close(); });

// the phone app's quiz options (quizSteps.ts) and the portal's goals (Welcome.tsx)
const APP_GOALS = ['Energy and sleep', 'Strength', 'Fat loss', 'Endurance', 'Longevity', 'Stress', 'Mobility', 'Habits'];
const APP_ACTIVITY = ['sedentary', 'light', 'moderate', 'very', 'athlete'];
const APP_FITNESS = ['beginner', 'intermediate', 'advanced', 'competitive'];
const APP_LIFESTYLE = ['vegan', 'vegetarian', 'gluten_free', 'dairy_free', 'home_workouts', 'gym_access', 'morning', 'evening', 'stress', 'sleep', 'fasting', 'supplements_ok', 'outdoor', 'no_equipment'];
const APP_GENDERS = ['female', 'male', 'other', 'prefer_not_to_say'];
const PORTAL_GOALS = ['Energy and sleep', 'Strength', 'Fat loss', 'Endurance', 'Longevity', 'Stress', 'Mobility', 'Habits'];

let registered = 0;
async function newMember(): Promise<{ c: Client; id: string; email: string }> {
  const c = client(h.app);
  const email = `onboarding.rules.${++registered}@demo.bioptime.test`;
  const reg = await c.post('/api/auth/register', { email, password: 'A-long-demo-password-2', name: 'Rules Member', acceptTerms: true, acceptPrivacy: true, termsVersion: '2026-10-17' });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  assert.equal((await c.post('/api/auth/verify-email', { token: (reg.json.verification as { demoToken: string }).demoToken })).status, 200);
  return { c, id: userId(h.ctx, email), email };
}

/** Everything onboarding can write for a member: the account, the profile, the saved steps and the consents. */
function stored(id: string): string {
  return JSON.stringify({
    user: h.db.get('SELECT name, phone, role, state FROM users WHERE id = ?', [id]),
    profile: h.db.get('SELECT * FROM member_profiles WHERE user_id = ?', [id]),
    progress: h.db.get('SELECT step, data FROM onboarding_progress WHERE user_id = ?', [id]),
    consents: h.db.all('SELECT kind, version, granted FROM member_consents WHERE user_id = ? ORDER BY at, kind', [id]),
  });
}

const fieldsOf = (r: { json: { error?: { details?: unknown } } }) => ((r.json.error?.details ?? []) as Array<{ path: string }>).map((d) => d.path);

test('onboarding refuses every profile and goals value PATCH /me/profile refuses, and stores nothing of it', async () => {
  const { c, id } = await newMember();
  const cases: Array<[step: 'profile' | 'goals', field: string, value: unknown]> = [
    ['profile', 'dateOfBirth', 'not-a-date'], ['profile', 'dateOfBirth', '2026-02-30'], ['profile', 'dateOfBirth', '1990-1-5'],
    ['profile', 'name', 'N'.repeat(1_040_000)], ['profile', 'name', 'N'.repeat(121)], ['profile', 'name', 'N'],
    ['profile', 'gender', 'astronaut'], ['profile', 'pincode', '12'], ['profile', 'phone', '12ab'],
    ['profile', 'city', 'C'.repeat(81)], ['profile', 'state', 'S'.repeat(81)], ['profile', 'address', 'A'.repeat(401)], ['profile', 'timezone', 'Z'.repeat(65)],
    ['profile', 'city', { nested: true }], ['profile', 'dateOfBirth', 19900101],
    ['goals', 'goals', 'Strength'], ['goals', 'goals', Array.from({ length: 9 }, (_, i) => `Goal ${i + 1}`)], ['goals', 'goals', ['G'.repeat(81)]], ['goals', 'goals', ['']],
    ['goals', 'preferences', 'x'], ['goals', 'preferences', { notes: 'P'.repeat(1_000_000) }], ['goals', 'preferences', { notes: 'P'.repeat(2_000) }],
  ];
  for (const [step, field, value] of cases) {
    const label = `${step}.${field} = ${JSON.stringify(value).slice(0, 40)}`;
    const before = stored(id);
    const patch = await c.patch('/api/me/profile', { [field]: value });
    assert.equal(patch.status, 400, `PATCH /me/profile refuses ${label}`);
    const r = await c.post('/api/me/onboarding', { step, data: { [field]: value } });
    assert.equal(r.status, 400, `onboarding refuses ${label}: ${r.text.slice(0, 200)}`);
    assert.equal(r.json.error?.code, 'VALIDATION_FAILED', label);
    assert.ok(fieldsOf(r).some((p) => p === `data.${field}` || p.startsWith(`data.${field}.`)), `${label}: the refusal names the field (${fieldsOf(r).join(', ')})`);
    assert.ok(r.text.length < 2_000, `${label}: the refusal does not echo the value back (${r.text.length} bytes)`);
    assert.equal(stored(id), before, `${label}: nothing stored`);
  }
  // preferences nested too deeply to be written out as JSON at all are refused the same way, not failed on
  const deep = '{"a":'.repeat(10_000) + '1' + '}'.repeat(10_000);
  for (const [method, url, payload] of [['PATCH', '/api/me/profile', `{"preferences":${deep}}`], ['POST', '/api/me/onboarding', `{"step":"goals","data":{"preferences":${deep}}}`]] as const) {
    const before = stored(id);
    const r = await h.app.inject({ method, url, headers: { 'content-type': 'application/json', 'x-bioptime-client': 'web', cookie: c.cookie }, payload });
    assert.equal(r.statusCode, 400, `${method} ${url} with preferences nested 10,000 deep: ${r.body.slice(0, 200)}`);
    assert.equal(stored(id), before, `${method} ${url}: nothing stored`);
  }
  // the same steps with good values still go through
  assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: { dateOfBirth: '1990-01-05', gender: 'female', pincode: '682001' } })).status, 200);
  assert.equal((await c.post('/api/me/onboarding', { step: 'goals', data: { goals: ['Strength'], preferences: { notes: 'P'.repeat(1_900) } } })).status, 200);
});

test('the consents step is held to the rules of POST /me/consents', async () => {
  const { c, id } = await newMember();
  for (const [label, data, direct] of [
    ['a version of 41 characters', { healthData: true, version: 'V'.repeat(41) }, { kind: 'health_data', granted: true, version: 'V'.repeat(41) }],
    ['a version of 100,000 characters', { healthData: true, version: 'V'.repeat(100_000) }, { kind: 'health_data', granted: true, version: 'V'.repeat(100_000) }],
    ['an empty version', { healthData: true, version: '' }, { kind: 'health_data', granted: true, version: '' }],
    ['health data "no" as a string', { healthData: 'no' }, { kind: 'health_data', granted: 'no', version: 'onboarding-2026-10' }],
    ['marketing as 1', { healthData: true, marketing: 1 }, { kind: 'marketing', granted: 1, version: 'onboarding-2026-10' }],
  ] as Array<[string, Record<string, unknown>, Record<string, unknown>]>) {
    assert.equal((await c.post('/api/me/consents', direct)).status, 400, `POST /me/consents refuses ${label}`);
    const before = stored(id);
    const r = await c.post('/api/me/onboarding', { step: 'consents', data });
    assert.equal(r.status, 400, `onboarding refuses ${label}: ${r.text.slice(0, 200)}`);
    assert.equal(stored(id), before, `${label}: no consent recorded and the step not saved`);
  }
  const ob = (await c.get('/api/me/onboarding')).json as { completedAt: string | null };
  assert.equal(ob.completedAt, null, 'nothing refused completed onboarding');
});

test('keys a step does not know are dropped, as PATCH /me/profile drops them', async () => {
  const { c, id } = await newMember();
  const junk = 'J'.repeat(100_000);
  assert.equal((await c.post('/api/me/onboarding', { step: 'programme_info', data: { seen: true, junk } })).status, 200);
  assert.equal((await c.post('/api/me/onboarding', { step: 'how_it_works', data: { seen: true, junk } })).status, 200);
  assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: { city: ' Kochi ', role: 'admin', state_: junk } })).status, 200);
  assert.equal((await c.post('/api/me/onboarding', { step: 'goals', data: { goals: ['Strength'], extra: junk } })).status, 200);
  const ob = await c.get('/api/me/onboarding');
  const saved = (ob.json as { savedData: Record<string, unknown> }).savedData;
  assert.deepEqual(saved.programme_info, { seen: true });
  assert.deepEqual(saved.how_it_works, { seen: true });
  assert.deepEqual(saved.profile, { city: 'Kochi' }, 'trimmed as the profile trims, unknown keys gone');
  assert.deepEqual(saved.goals, { goals: ['Strength'] });
  assert.ok(ob.text.length < 5_000, `GET /me/onboarding stays small (${ob.text.length} bytes)`);
  assert.equal(h.db.get<{ role: string }>('SELECT role FROM users WHERE id = ?', [id])!.role, 'member');
  assert.equal(h.db.get<{ city: string }>('SELECT city FROM member_profiles WHERE user_id = ?', [id])!.city, 'Kochi');
});

test('every value the phone app sends through its first-run setup is accepted and stored as sent', async () => {
  const { c, id } = await newMember();
  // the consent screen first (POST /me/consents, one per kind), then the two slides
  const kinds = { healthData: 'health_data', coachSharing: 'coach_sharing', labConsent: 'lab_consent', marketing: 'marketing' } as const;
  for (const [k, kind] of Object.entries(kinds)) assert.equal((await c.post('/api/me/consents', { kind, version: 'onboarding-2026-10', granted: k !== 'marketing' })).status, 200, kind);
  for (const step of ['programme_info', 'how_it_works']) assert.equal((await c.post('/api/me/onboarding', { step, data: { seen: true } })).status, 200, step);
  // the quiz saves goals with the whole preferences object each time, merged over what the server had: from nothing
  // chosen yet to every answer at its longest
  const server = { language: 'English', trainingDays: 3 };
  assert.equal((await c.post('/api/me/onboarding', { step: 'goals', data: { goals: [], preferences: {} } })).status, 200, 'nothing chosen yet');
  for (const heightCm of [100, 172.5, 250]) assert.equal((await c.post('/api/me/onboarding', { step: 'goals', data: { goals: ['Strength'], preferences: { heightCm, lifestyle: [] } } })).status, 200, `height ${heightCm}`);
  for (const activityLevel of APP_ACTIVITY) for (const fitnessLevel of APP_FITNESS) {
    const r = await c.post('/api/me/onboarding', { step: 'goals', data: { goals: APP_GOALS, preferences: { ...server, activityLevel, fitnessLevel, heightCm: 250, lifestyle: APP_LIFESTYLE } } });
    assert.equal(r.status, 200, `${activityLevel}, ${fitnessLevel}: ${r.text.slice(0, 200)}`);
  }
  // the profile: the whole object, non-empty fields only, after date of birth, gender and place
  const year = new Date().getUTCFullYear();
  for (const dateOfBirth of [`${year - 18}-12-31`, `${year - 100}-01-01`, '2004-02-29', '1990-10-05']) assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: { dateOfBirth } })).status, 200, dateOfBirth);
  for (const gender of APP_GENDERS) assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: { dateOfBirth: '1990-10-05', gender } })).status, 200, gender);
  const place = { dateOfBirth: '1990-10-05', gender: 'female', city: 'Thiruvananthapuram', state: 'Kerala', pincode: '695001', address: 'Flat 4B, Ananda Nilayam\nTC 12/345, Kowdiar\nനന്ദി' };
  assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: place })).status, 200);
  assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: { ...place, city: 'C'.repeat(80), state: 'S'.repeat(80), address: 'A'.repeat(400) } })).status, 200, 'the longest place the profile takes');
  assert.equal((await c.post('/api/me/onboarding', { step: 'profile', data: place })).status, 200);
  // sending: the onboarding consents step with the same choices, then done
  assert.equal((await c.post('/api/me/onboarding', { step: 'consents', data: { healthData: true, coachSharing: true, labConsent: true, marketing: false, version: 'onboarding-2026-10' } })).status, 200);
  const done = await c.post('/api/me/onboarding', { step: 'done', data: {} });
  assert.equal(done.status, 200);
  assert.ok((done.json as { completedAt: string | null }).completedAt, 'onboarding completed');
  const profile = (await c.get('/api/me/profile')).json as { profile: Record<string, unknown> };
  for (const [k, v] of Object.entries(place)) assert.equal(profile.profile[k], v, k);
  assert.deepEqual(profile.profile.goals, APP_GOALS);
  assert.deepEqual(profile.profile.preferences, { ...server, activityLevel: 'athlete', fitnessLevel: 'competitive', heightCm: 250, lifestyle: APP_LIFESTYLE }, 'the last whole object the goals step sent');
  assert.equal(h.db.get<{ n: number }>("SELECT COUNT(*) n FROM member_consents WHERE user_id = ? AND version = 'onboarding-2026-10'", [id])!.n, 8);
});

test('every value the portal sends through its welcome page is accepted', async () => {
  for (const [city, dob, goals, coach, lab, marketing] of [
    ['Kochi', '1985-06-15', PORTAL_GOALS, true, true, false],
    ['C'.repeat(80), '', [], false, false, true], // the city field takes 80 characters; the date is optional
    ['', `${new Date().getUTCFullYear() - 18}-01-01`, ['Habits'], true, false, false],
  ] as Array<[string, string, string[], boolean, boolean, boolean]>) {
    const { c } = await newMember();
    const profile: Record<string, string> = {};
    if (city.trim()) profile.city = city.trim();
    if (dob) profile.dateOfBirth = dob;
    const steps: Array<[string, Record<string, unknown>]> = [['profile', profile], ['goals', { goals }], ['programme_info', { seen: true }], ['how_it_works', { seen: true }], ['consents', { healthData: true, coachSharing: coach, labConsent: lab, marketing, version: 'web-2026-10-17' }], ['done', {}]];
    for (const [step, data] of steps) {
      const r = await c.post('/api/me/onboarding', { step, data });
      assert.equal(r.status, 200, `${step} ${JSON.stringify(data).slice(0, 60)}: ${r.text.slice(0, 200)}`);
    }
    const ob = (await c.get('/api/me/onboarding')).json as { completedAt: string | null };
    assert.ok(ob.completedAt, 'onboarding completed');
  }
});

test('a date of birth stored before these rules does not break the coach\'s client list or the client page', async () => {
  const memberId = userId(h.ctx, DEMO.member);
  const coach = client(h.app);
  await coach.login(DEMO.coach, DEMO_PASSWORDS.coach, 'dashboard');
  const keep = h.db.get<{ date_of_birth: string | null }>('SELECT date_of_birth FROM member_profiles WHERE user_id = ?', [memberId])!.date_of_birth;
  try {
    for (const bad of ['not-a-date', '2026-02-30', '', '1990-13-01T00:00:00Z']) {
      h.db.run('UPDATE member_profiles SET date_of_birth = ? WHERE user_id = ?', [bad, memberId]);
      const list = await coach.get('/api/coach/clients');
      assert.equal(list.status, 200, `the list with ${JSON.stringify(bad)} stored: ${list.text.slice(0, 200)}`);
      const row = (list.json as { items: Array<{ id: string; age: number | null }> }).items.find((i) => i.id === memberId);
      assert.ok(row, 'the client is listed');
      assert.equal(row.age, null, 'no age from a date that is not one');
      const one = await coach.get(`/api/coach/clients/${memberId}`);
      assert.equal(one.status, 200, `the client page with ${JSON.stringify(bad)} stored: ${one.text.slice(0, 200)}`);
      const page = one.json as { member: { age: number | null }; profile: { profile: { age: number | null } } };
      assert.deepEqual([page.member.age, page.profile.profile.age], [null, null]);
    }
  } finally { h.db.run('UPDATE member_profiles SET date_of_birth = ? WHERE user_id = ?', [keep, memberId]); }
  const again = (await coach.get(`/api/coach/clients/${memberId}`)).json as { member: { age: number | null }; profile: { profile: { age: number | null } } };
  assert.equal(typeof again.member.age, 'number', 'a real date gives an age again');
  assert.equal(again.member.age, again.profile.profile.age);
});

test('a date of birth stored before these rules is not sent to the laboratory: booking a blood test is refused as without one, and nothing is booked', async () => {
  const memberId = userId(h.ctx, DEMO.member2); // Vikram: a package with a blood test left, lab consent, a mobile number
  const m = client(h.app);
  await m.login(DEMO.member2, DEMO_PASSWORDS.member);
  let day = addDays(h.ctx.now(), 4).slice(0, 10);
  while ([0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) day = addDays(`${day}T00:00:00Z`, 1).slice(0, 10);
  const test = ((await m.get('/api/me/bloodwork/tests')).json.items as Array<{ id: string; name: string }>).find((t) => t.name.startsWith('Lipid'))!;
  const slot = ((await m.get(`/api/me/bloodwork/slots?date=${day}&pincode=560034`)).json.slots as Array<{ startAt: string; labId: string }>)[0]!;
  const booking = { testId: test.id, slotAt: slot.startAt, labId: slot.labId, pincode: '560034', address: '12 Demo Street', city: 'Bengaluru', state: 'Karnataka' };
  const bookings = () => h.db.get<{ n: number }>('SELECT COUNT(*) n FROM bloodwork_bookings WHERE member_id = ?', [memberId])!.n;
  const reserved = async () => ((await m.get('/api/me/entitlements')).json.bloodwork as { reserved: number }).reserved;
  const before = { bookings: bookings(), reserved: await reserved() };
  const keep = h.db.get<{ date_of_birth: string | null }>('SELECT date_of_birth FROM member_profiles WHERE user_id = ?', [memberId])!.date_of_birth;
  assert.ok(keep, 'the seed gives Vikram a date of birth');
  try {
    for (const bad of ['not-a-date', '2026-02-30', '1990-1-5', '1990-13-01T00:00:00Z']) {
      h.db.run('UPDATE member_profiles SET date_of_birth = ? WHERE user_id = ?', [bad, memberId]);
      const r = await m.post('/api/me/bloodwork/bookings', { ...booking, idempotencyKey: `stored-dob-${bad}` });
      assert.deepEqual([r.status, (r.json.error?.details as { code?: string } | undefined)?.code], [409, 'PROFILE_INCOMPLETE'], `${JSON.stringify(bad)} stored: ${r.text.slice(0, 300)}`);
      assert.deepEqual({ bookings: bookings(), reserved: await reserved() }, before, `${JSON.stringify(bad)} stored: nothing was booked or reserved`);
    }
    // a day after today, which the profile takes (it checks only that the day exists): the laboratory would get a
    // negative age, so it is refused in the same way
    for (const later of [addDays(h.ctx.now(), 1).slice(0, 10), addDays(h.ctx.now(), 400).slice(0, 10)]) {
      h.db.run('UPDATE member_profiles SET date_of_birth = ? WHERE user_id = ?', [later, memberId]);
      const r = await m.post('/api/me/bloodwork/bookings', { ...booking, idempotencyKey: `stored-dob-${later}` });
      assert.deepEqual([r.status, (r.json.error?.details as { code?: string } | undefined)?.code], [409, 'PROFILE_INCOMPLETE'], `${later} stored: ${r.text.slice(0, 300)}`);
      assert.deepEqual({ bookings: bookings(), reserved: await reserved() }, before, `${later} stored: nothing was booked or reserved`);
    }
  } finally { h.db.run('UPDATE member_profiles SET date_of_birth = ? WHERE user_id = ?', [keep, memberId]); }
  // with a real date the same booking goes through, and the laboratory gets the date and an age
  const ok = await m.post('/api/me/bloodwork/bookings', { ...booking, idempotencyKey: 'stored-dob-real' });
  assert.equal(ok.status, 201, ok.text.slice(0, 300));
  const patient = JSON.parse(h.db.get<{ patient: string }>('SELECT patient FROM bloodwork_bookings WHERE id = ?', [(ok.json as { id: string }).id])!.patient) as { dateOfBirth: string; age: number };
  assert.equal(patient.dateOfBirth, keep);
  assert.equal(typeof patient.age, 'number');
  assert.ok(patient.age >= 0, String(patient.age));
});
