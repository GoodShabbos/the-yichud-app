import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const A = 'a'.repeat(36), B = 'b'.repeat(36);
const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')
  .replace('create extension if not exists pg_cron;', ''); // not available in the in-memory database

// Starting Postgres is slow, so the tests share one and each begins with empty tables.
const pg = new PGlite();
await pg.exec(`create role anon; create role authenticated; create publication supabase_realtime;
  create schema cron; create function cron.schedule(text, text, text) returns int language sql as 'select 1';`);
await pg.exec(schema);
// A dot from before the update has to survive it.
await pg.exec(`select * from place_request('${A}', 51.5, -0.1, 30, 'Old address', '')`);
await pg.exec(readFileSync(new URL('./update-1.sql', import.meta.url), 'utf8'));
await pg.exec(readFileSync(new URL('./update-2.sql', import.meta.url), 'utf8'));
// The sender's real key is secret, so the tests swap in the fingerprint of their own.
const KEY = 'test-key';
await pg.exec(readFileSync(new URL('./update-3.sql', import.meta.url), 'utf8')
  .replace(/<> '[0-9a-f]{64}'/, `<> '${createHash('sha256').update(KEY).digest('hex')}'`));
const beforeUpdate = (await pg.query('select * from my_request($1)', [A])).rows;
const beforePublic = (await pg.query('select * from active_requests()')).rows;

async function db() {
  await pg.exec(`reset role; truncate public.shomer_requests, private.request_owners, private.request_photos, private.rate_log, private.reports, private.blocks, private.banned, private.request_details, private.shomrim, private.push_devices, private.outbox;
    select set_config('request.headers', '', false); set role anon`);
  return pg;
}
const place = (pg, s, min = 30, lat = 51.5) => pg.query('select * from place_request($1,$2,$3,$4,null,$5)', [s, lat, -0.1, min, 'Side door']);
const active = async (pg) => (await pg.query('select * from active_requests()')).rows;

test('place, see, replace and remove', async () => {
  const pg = await db();
  const mine = (await place(pg, A)).rows[0];
  assert.ok(Math.abs(mine.seconds_left - 1800) < 5);
  await place(pg, B);
  assert.equal((await active(pg)).length, 2);
  await place(pg, A, 15, 40);
  assert.equal((await active(pg)).length, 2, 'one dot per device');
  await pg.query('select remove_request($1)', [A]);
  assert.equal((await active(pg)).length, 1);
  assert.equal((await pg.query('select * from my_request($1)', [B])).rows.length, 1);
});

test('no fixed time gets the 12 hour backstop', async () => {
  const row = (await place(await db(), A, null)).rows[0];
  assert.equal(row.until_removed, true);
  assert.ok(Math.abs(row.seconds_left - 43200) < 5);
});

test('public cannot write directly, read owners or clean up', async () => {
  const pg = await db();
  await place(pg, A);
  await assert.rejects(pg.query('delete from shomer_requests'), /permission denied/);
  await assert.rejects(pg.query("insert into shomer_requests(lat,lng,expires_at) values (1,1,now()+'1 day')"), /permission denied/);
  await assert.rejects(pg.query('select * from private.request_owners'), /permission denied/);
  await assert.rejects(pg.query('select private.clean_up()'), /permission denied/);
});

test('address and notes are tidied and limited', async () => {
  const pg = await db();
  const add = (address, notes) => pg.query('select * from place_request($1,51.5,-0.1,30,$2,$3)', [A, address, notes]);
  await add(' 1 Test Street ', 'Side door');
  const [row] = (await pg.query('select * from my_request($1)', [A])).rows;
  assert.equal(row.address, '1 Test Street');
  assert.equal(row.notes, 'Side door');
  assert.equal((await add('  ', 'x')).rows[0].address, null);
  await assert.rejects(add('x'.repeat(201), 'x'), /check constraint/);
  await assert.rejects(add('', 'x'.repeat(301)), /check constraint/);
});

test('bad input is refused', async () => {
  const pg = await db();
  await assert.rejects(place(pg, A, 99999), /invalid duration/);
  await assert.rejects(place(pg, 'short'), /invalid device/);
  await assert.rejects(place(pg, A, 15, 91), /check constraint/);
});

test('rate limits by device and by network', async () => {
  const pg = await db();
  for (let i = 0; i < 10; i++) await place(pg, A);
  await assert.rejects(place(pg, A), /too many/);
  await pg.query(`select set_config('request.headers', '{"cf-connecting-ip":"1.2.3.4"}', false)`);
  for (let i = 0; i < 30; i++) await place(pg, String(i).padStart(36, 'x'));
  await assert.rejects(place(pg, B), /too many/);
});

test('expired dots are hidden, then deleted', async () => {
  const pg = await db();
  await place(pg, A);
  await pg.exec("reset role; update shomer_requests set expires_at = now() - interval '1 second'; set role anon");
  assert.equal((await active(pg)).length, 0);
  assert.equal((await pg.query('select * from shomer_requests')).rows.length, 0);
  await pg.exec('reset role; select private.clean_up()');
  assert.equal((await pg.query('select * from shomer_requests')).rows.length, 0);
  assert.equal((await pg.query('select * from private.request_owners')).rows.length, 0);
});

test('the update keeps existing dots', () => {
  assert.equal(beforeUpdate.length, 1);
  assert.equal(beforeUpdate[0].address, 'Old address');
  assert.match(beforeUpdate[0].code, /^[a-z2-9]{10}$/);
  assert.equal(beforeUpdate[0].lat, 51.5);
  assert.notEqual(beforePublic[0].lat, 51.5);
});

test('notes are required', async () => {
  const pg = await db();
  for (const notes of [null, '', ' \n ']) {
    await assert.rejects(pg.query('select * from place_request($1,51.5,-0.1,30,null,$2)', [A, notes]), /notes required/);
  }
});

test('every dot gets its own short code', async () => {
  const pg = await db();
  const codes = new Set();
  for (let i = 0; i < 25; i++) codes.add((await place(pg, String(i).padStart(36, 'y'))).rows[0].code);
  assert.equal(codes.size, 25);
  for (const c of codes) assert.match(c, /^[a-hjkmnp-z2-9i]{10}$/);
});

test('photos: shared, checked, private and deleted with the dot', async () => {
  const pg = await db();
  const jpeg = (size) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, 7)]).toString('base64');
  const add = (photo) => pg.query('select * from place_request($1,51.5,-0.1,30,null,$2,$3)', [A, 'x', photo]);
  const get = async (id, who = A) => (await pg.query('select request_photo($1,$2) as p', [id, who])).rows[0].p;
  const row = (await add(jpeg(5000))).rows[0];
  assert.equal(row.has_photo, true);
  assert.equal(await get(row.id), jpeg(5000));
  assert.equal(await get(row.id, B), null, 'not for strangers');
  assert.equal((await pg.query('select request_photo($1,null,$2) as p', [row.id, row.code])).rows[0].p, jpeg(5000), 'link works');
  await assert.rejects(pg.query('select * from private.request_photos'), /permission denied/);
  await assert.rejects(add(jpeg(400001)), /check constraint/);
  await assert.rejects(add(Buffer.from('<svg onload=x>').toString('base64')), /check constraint/);
  await pg.query('select remove_request($1)', [A]);
  assert.equal(await get(row.id), null);
  await pg.exec('reset role');
  assert.equal((await pg.query('select * from private.request_photos')).rows.length, 0);
  await pg.exec('set role anon');
  assert.equal((await place(pg, A)).rows[0].has_photo, false);
});

const hidden = async (pg, s) => (await pg.query('select hidden_requests($1) as id', [s])).rows.map((r) => r.id);

test('hiding covers later requests, only for that person', async () => {
  const pg = await db(), C = 'c'.repeat(36);
  const first = (await place(pg, A)).rows[0];
  await place(pg, C);
  await pg.query('select block_poster($1,$2)', [B, first.id]);
  assert.deepEqual(await hidden(pg, B), [first.id]);
  const second = (await place(pg, A)).rows[0];
  assert.deepEqual(await hidden(pg, B), [second.id]);
  assert.deepEqual(await hidden(pg, C), []);
  assert.equal((await active(pg)).length, 2, 'others still see it');
  await pg.exec('reset role');
  assert.equal((await pg.query('select * from private.reports')).rows.length, 0);
});

test('reports are private, counted once and can lead to a ban', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  for (let i = 0; i < 2; i++) await pg.query('select block_poster($1,$2,$3)', [B, dot.id, 'fake']);
  await assert.rejects(pg.query('select block_poster($1,$2,$3)', ['d'.repeat(36), dot.id, 'nonsense']), /check constraint/);
  for (const t of ['reports', 'blocks', 'banned']) await assert.rejects(pg.query(`select * from private.${t}`), /permission denied/);
  await assert.rejects(pg.query('select private.ban(1)'), /permission denied/);
  await pg.exec('reset role');
  const { rows } = await pg.query('select * from private.reports');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].notes, 'Side door');
  assert.equal((await pg.query('select private.ban($1) as r', [rows[0].id])).rows[0].r, 'Removed and banned');
  await pg.exec('set role anon');
  assert.equal((await active(pg)).length, 0);
  await assert.rejects(place(pg, A), /banned/);
  assert.equal((await place(pg, B)).rows.length, 1);
});

test('you cannot report yourself, and reporting is limited', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  await pg.query('select block_poster($1,$2,$3)', [A, dot.id, 'fake']);
  assert.deepEqual(await hidden(pg, A), []);
  for (let i = 0; i < 20; i++) await pg.query('select block_poster($1,$2)', [B, dot.id]);
  await assert.rejects(pg.query('select block_poster($1,$2)', [B, dot.id]), /too many/);
});

test('old reports are deleted after 30 days', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  await pg.query('select block_poster($1,$2,$3)', [B, dot.id, 'unsafe']);
  await pg.exec("reset role; update private.reports set created_at = now() - interval '31 days'; select private.clean_up()");
  assert.equal((await pg.query('select * from private.reports')).rows.length, 0);
});

const call = async (pg, f, ...a) => (await pg.query(`select * from ${f}(${a.map((_, i) => '$' + (i + 1))})`, a)).rows;
const C2 = 'e'.repeat(36);

test('the public sees only an area that contains the spot', async () => {
  const pg = await db();
  for (const [lat, lng] of [[51.5, -0.1], [31.77, 35.21], [-33.9, 151.2], [40.7, -74], [69.6, 18.9], [0, 0]]) {
    await pg.query('select * from place_request($1,$2,$3,30,$4,$5)', [A, lat, lng, 'Secret Street', 'Secret door']);
    const [row] = (await pg.query('select * from shomer_requests')).rows;
    assert.deepEqual(Object.keys(row).sort(), ['created_at', 'expires_at', 'id', 'lat', 'lng', 'rev', 'shomrim', 'until_removed']);
    const metres = Math.hypot((row.lat - lat) * 111320, (row.lng - lng) * 111320 * Math.cos(lat * Math.PI / 180));
    assert.ok(metres < 290, `${metres} m`);
    await pg.exec('reset role; truncate private.rate_log; set role anon');
  }
  const first = (await place(pg, A)).rows[0] && (await active(pg))[0];
  await place(pg, A);
  assert.equal((await active(pg))[0].lat, first.lat, 'asking again gives nothing extra away');
  await assert.rejects(pg.query('select * from private.request_details'), /permission denied/);
  await assert.rejects(pg.query('select * from private.shomrim'), /permission denied/);
});

test('accepting gives the details at once, and the person asking can remove a Shomer', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  assert.deepEqual(await call(pg, 'my_shmiras', B), []);
  await call(pg, 'accept_shmira', B, dot.id, '  Dovid \n C ');
  let [job] = await call(pg, 'my_shmiras', B);
  assert.equal(job.state, 'accepted');
  assert.equal(job.lat, 51.5);
  assert.equal(job.notes, 'Side door');
  const [helper] = await call(pg, 'my_helpers', A);
  assert.equal(helper.name, 'Dovid C');
  assert.deepEqual(await call(pg, 'my_helpers', B), [], 'only the person asking sees names');
  assert.equal((await active(pg))[0].shomrim, 1);
  await call(pg, 'accept_shmira', C2, dot.id, 'Later'); // still open to others
  assert.equal((await active(pg))[0].shomrim, 2);
  await call(pg, 'remove_helper', C2, helper.id);
  assert.equal((await active(pg))[0].shomrim, 2, 'only the person asking can remove');
  await call(pg, 'remove_helper', A, helper.id);
  [job] = await call(pg, 'my_shmiras', B);
  assert.equal(job.state, 'removed');
  assert.equal(job.lat ?? job.lng ?? job.address ?? job.notes, null);
  assert.equal((await active(pg))[0].shomrim, 1);
  await call(pg, 'leave_shmira', B, dot.id);
  await call(pg, 'accept_shmira', B, dot.id, 'Again');
  assert.equal((await call(pg, 'my_shmiras', B))[0].state, 'removed', "can't come back after being removed");
});

test('accepting is checked and limited', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  await assert.rejects(call(pg, 'accept_shmira', A, dot.id, 'Me'), /not available/);
  await assert.rejects(call(pg, 'accept_shmira', B, dot.id, ' '), /name required/);
  await assert.rejects(call(pg, 'accept_shmira', B, dot.id, 'x'.repeat(41)), /check constraint/);
  await call(pg, 'accept_shmira', B, dot.id, 'B');
  await call(pg, 'leave_shmira', B, dot.id);
  assert.equal((await call(pg, 'my_shmiras', B)).length, 0);
  for (let i = 0; i < 5; i++) await call(pg, 'accept_shmira', B, dot.id, 'B');
  await assert.rejects(call(pg, 'accept_shmira', B, dot.id, 'B'), /too many/);
});

test('a reported Shomer is removed, blocked and can be banned', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  await call(pg, 'accept_shmira', B, dot.id, 'Bad');
  const [h] = await call(pg, 'my_helpers', A);
  await call(pg, 'report_helper', C2, h.id, 'unsafe');
  assert.equal((await call(pg, 'my_helpers', A)).length, 1, 'only the person asking can');
  await call(pg, 'report_helper', A, h.id, 'unsafe');
  assert.equal((await call(pg, 'my_helpers', A)).length, 0);
  const next = (await place(pg, A)).rows[0];
  await assert.rejects(call(pg, 'accept_shmira', B, next.id, 'Bad'), /not available/);
  await pg.exec('reset role');
  const [r] = (await pg.query('select * from private.reports')).rows;
  assert.match(r.notes, /Bad/);
  await pg.query('select private.ban($1)', [r.id]);
  await pg.exec('set role anon');
  const other = (await place(pg, C2)).rows[0];
  await assert.rejects(call(pg, 'accept_shmira', B, other.id, 'Bad'), /banned/);
});

test('the link opens the details, and a wrong one does not', async () => {
  const pg = await db();
  const dot = (await place(pg, A)).rows[0];
  assert.equal((await call(pg, 'open_link', dot.code))[0].lat, 51.5);
  assert.equal((await call(pg, 'open_link', 'aaaaaaaaaa')).length, 0);
});

test('notifications: accepted, then done, however it ends', async () => {
  const pg = await db();
  const sub = (who) => call(pg, 'save_push', who, 'https://fcm.googleapis.com/fcm/send/' + who[0], 'p'.repeat(87), 'a'.repeat(22));
  await assert.rejects(call(pg, 'save_push', A, 'https://evil.example/fcm.googleapis.com/', 'p'.repeat(87), 'a'.repeat(22)), /check constraint/);
  await sub(A); await sub(B); await sub(C2);
  const sent = async () => (await call(pg, 'take_outbox', KEY)).map((m) => m.kind + ':' + m.endpoint.at(-1));
  await assert.rejects(call(pg, 'take_outbox', 'wrong'), /not allowed/);
  const dot = (await place(pg, A)).rows[0];
  await call(pg, 'accept_shmira', B, dot.id, 'B');
  assert.deepEqual(await sent(), ['accepted:a']);
  await call(pg, 'accept_shmira', C2, dot.id, 'Removed');
  await call(pg, 'remove_helper', A, (await call(pg, 'my_helpers', A))[1].id);
  await sent();
  await call(pg, 'remove_request', A);
  assert.deepEqual(await sent(), ['done:b'], 'not to someone who was removed');
  const two = (await place(pg, A)).rows[0];
  await call(pg, 'accept_shmira', B, two.id, 'B');
  await sent();
  await pg.exec("reset role; update shomer_requests set expires_at = now() - interval '1 second'; select private.clean_up(); set role anon");
  assert.deepEqual(await sent(), ['done:b'], 'time ran out');
  assert.deepEqual(await call(pg, 'my_shmiras', B), []);
});
