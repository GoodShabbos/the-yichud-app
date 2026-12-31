import { createClient } from '@supabase/supabase-js';
import type { Area, Backend, Dot, Helper, MyDot } from './types';
import { deviceSecret } from './device';

interface AreaRow { id: string; lat: number; lng: number; seconds_left: number; shomrim: number; rev: number }
interface LiveRow extends Omit<AreaRow, 'seconds_left'> { created_at: string; expires_at: string }
interface Row { id: string; lat: number; lng: number; address: string | null; notes: string | null; has_photo: boolean; seconds_left: number }
interface MyRow extends Row { code: string; until_removed: boolean }
interface ShmiraRow extends Row { state: 'accepted' | 'removed' }

const endsAt = (r: { seconds_left: number }) => Date.now() + r.seconds_left * 1000;
const toDot = (r: Row): Dot => ({ id: r.id, lat: r.lat, lng: r.lng, address: r.address ?? '', notes: r.notes ?? '', hasPhoto: r.has_photo, endsAt: endsAt(r) });
const toMine = (r: MyRow): MyDot => ({ ...toDot(r), code: r.code, untilRemoved: r.until_removed });

export function supabaseBackend(url: string, key: string): Backend {
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const p_secret = deviceSecret();

  async function rpc<T>(name: string, args = {}, seconds = 12): Promise<T> {
    const { data, error } = await db.rpc(name, args).abortSignal(AbortSignal.timeout(seconds * 1000));
    if (error) throw new Error(error.message);
    return data as T;
  }
  // Sends waiting notifications now. If this is missed, the website does it within a minute.
  const sendNow = () => void fetch('/notify', { method: 'POST', keepalive: true }).catch(() => {});

  // Set once this device has hidden someone, so nobody else pays for the extra lookup.
  const hides = () => !!localStorage.getItem('hides');
  let reload = () => {};

  return {
    subscribe(onAreas, onOnline) {
      const areas = new Map<string, Area>();
      let changes = 0;
      const emit = () => onAreas([...areas.values()]);
      const refresh = async () => {
        const before = changes;
        try {
          const [rows, hidden] = await Promise.all([rpc<AreaRow[]>('active_requests'), hides() ? rpc<string[]>('hidden_requests', { p_secret }) : ([] as string[])]);
          onOnline(true);
          if (before !== changes) return void refresh(); // a live change arrived meanwhile, so this list may be stale
          areas.clear();
          for (const { seconds_left, ...r } of rows) if (!hidden.includes(r.id)) areas.set(r.id, { ...r, endsAt: endsAt({ seconds_left }) });
          emit();
        } catch { onOnline(false); }
      };
      reload = () => { changes++; void refresh(); };
      db.channel('dots')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'shomer_requests' }, ({ new: n }) => {
          const r = n as LiveRow;
          changes++;
          if (hides()) return void refresh(); // it may be from someone hidden
          areas.set(r.id, { id: r.id, lat: r.lat, lng: r.lng, shomrim: r.shomrim, rev: r.rev, endsAt: Date.now() + Date.parse(r.expires_at) - Date.parse(r.created_at) });
          emit();
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'shomer_requests' }, ({ new: n }) => {
          const r = n as LiveRow, known = areas.get(r.id);
          changes++;
          if (!known) return void refresh();
          areas.set(r.id, { ...known, shomrim: r.shomrim, rev: r.rev });
          emit();
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'shomer_requests' }, ({ old }) => {
          changes++;
          areas.delete((old as { id: string }).id);
          emit();
        })
        .subscribe((s) => { if (s === 'SUBSCRIBED') void refresh(); });
      void refresh();
      // Catches anything missed while the phone slept or the live connection was down.
      setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
      addEventListener('online', () => void refresh());
    },
    async mine() { const [r] = await rpc<MyRow[]>('my_request', { p_secret }); return r ? toMine(r) : null; },
    async place(p, minutes, { address, notes }, photo) {
      const [r] = await rpc<MyRow[]>('place_request', { p_secret, p_lat: p.lat, p_lng: p.lng, p_minutes: minutes, p_address: address, p_notes: notes, p_photo: photo }, 40); // a photo can be slow on a weak signal
      return toMine(r);
    },
    async remove() { await rpc('remove_request', { p_secret }); sendNow(); },
    helpers: () => rpc<Helper[]>('my_helpers', { p_secret }),
    async removeHelper(id, reason) {
      if (reason) await rpc('report_helper', { p_secret, p_helper: id, p_reason: reason });
      else await rpc('remove_helper', { p_secret, p_helper: id });
    },
    async accept(id, name) { await rpc('accept_shmira', { p_secret, p_id: id, p_name: name }); sendNow(); },
    async leave(id) { await rpc('leave_shmira', { p_secret, p_id: id }); },
    async shmiras() {
      const rows = await rpc<ShmiraRow[]>('my_shmiras', { p_secret });
      return rows.map((r) => ({ id: r.id, removed: r.state === 'removed', dot: r.state === 'accepted' ? toDot(r) : null }));
    },
    async openLink(code) { const [r] = await rpc<Row[]>('open_link', { p_code: code }); return r ? toDot(r) : null; },
    async photo(id, code) { return rpc<string | null>('request_photo', { p_id: id, p_secret, p_code: code ?? null }, 30); },
    async block(id, reason) {
      await rpc('block_poster', { p_secret, p_id: id, p_reason: reason });
      localStorage.setItem('hides', '1');
      reload();
    },
    async savePush(sub) {
      const { endpoint, keys } = sub.toJSON();
      await rpc('save_push', { p_secret, p_endpoint: endpoint, p_p256dh: keys?.p256dh, p_auth: keys?.auth });
    },
  };
}
