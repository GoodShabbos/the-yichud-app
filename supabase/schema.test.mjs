import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
const beforeUpdate = (await pg.query('select * from active_requests()')).rows;

async function db() {
  await pg.exec(`reset role; truncate public.shomer_requests, private.request_owners, private.request_photos, private.rate_log, private.reports, private.blocks, private.banned;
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

test('address and notes are shared, tidied and limited', async () => {
  const pg = await db();
  const add = (address, notes) => pg.query('select * from place_request($1,51.5,-0.1,30,$2,$3)', [A, address, notes]);
  await add(' 1 Test Street ', 'Side door');
  const [row] = await active(pg);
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
  assert.match(beforeUpdate[0].code, /^[a-z2-9]{6}$/);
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
  for (const c of codes) assert.match(c, /^[a-hjkmnp-z2-9i]{6}$/);
});

test('photos: shared, checked, private and deleted with the dot', async () => {
  const pg = await db();
  const jpeg = (size) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, 7)]).toString('base64');
  const add = (photo) => pg.query('select * from place_request($1,51.5,-0.1,30,null,$2,$3)', [A, 'x', photo]);
  const get = async (id) => (await pg.query('select request_photo($1) as p', [id])).rows[0].p;
  const row = (await add(jpeg(5000))).rows[0];
  assert.equal(row.has_photo, true);
  assert.equal(await get(row.id), jpeg(5000));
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
