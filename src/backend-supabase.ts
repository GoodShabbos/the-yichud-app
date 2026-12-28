import { createClient } from '@supabase/supabase-js';
import type { Backend, Dot, MyDot } from './types';
import { deviceSecret } from './device';

interface Row { id: string; lat: number; lng: number; address: string | null; notes: string | null; code: string; has_photo: boolean; seconds_left: number; until_removed?: boolean }
interface Inserted extends Omit<Row, 'seconds_left'> { created_at: string; expires_at: string }
const toDot = (r: Row): Dot => ({ id: r.id, lat: r.lat, lng: r.lng, address: r.address ?? '', notes: r.notes ?? '', code: r.code, hasPhoto: r.has_photo, endsAt: Date.now() + r.seconds_left * 1000 });
const toMine = (r: Row): MyDot => ({ ...toDot(r), untilRemoved: !!r.until_removed });

export function supabaseBackend(url: string, key: string): Backend {
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const p_secret = deviceSecret();

  async function rpc<T>(name: string, args = {}, seconds = 12): Promise<T> {
    const { data, error } = await db.rpc(name, args).abortSignal(AbortSignal.timeout(seconds * 1000));
    if (error) throw new Error(error.message);
    return data as T;
  }

  // Set once this device has hidden someone, so nobody else pays for the extra lookup.
  const hides = () => !!localStorage.getItem('hides');
  let reload = () => {};

  return {
    subscribe(onDots, onOnline) {
      const dots = new Map<string, Dot>();
      let changes = 0;
      const emit = () => onDots([...dots.values()]);
      const refresh = async () => {
        const before = changes;
        try {
          const [rows, hidden] = await Promise.all([rpc<Row[]>('active_requests'), hides() ? rpc<string[]>('hidden_requests', { p_secret }) : ([] as string[])]);
          onOnline(true);
          if (before !== changes) return void refresh(); // a live change arrived meanwhile, so this list may be stale
          dots.clear();
          for (const r of rows) if (!hidden.includes(r.id)) dots.set(r.id, toDot(r));
          emit();
        } catch { onOnline(false); }
      };
      reload = () => { changes++; void refresh(); };
      db.channel('dots')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'shomer_requests' }, ({ new: n }) => {
          const r = n as Inserted;
          changes++;
          if (hides()) return void refresh(); // it may be from someone hidden
          dots.set(r.id, toDot({ ...r, seconds_left: (Date.parse(r.expires_at) - Date.parse(r.created_at)) / 1000 }));
          emit();
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'shomer_requests' }, ({ old }) => {
          changes++;
          dots.delete((old as { id: string }).id);
          emit();
        })
        .subscribe((s) => { if (s === 'SUBSCRIBED') void refresh(); });
      void refresh();
      // Catches anything missed while the phone slept or the live connection was down.
      setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
      addEventListener('online', () => void refresh());
    },
    async mine() { const [r] = await rpc<Row[]>('my_request', { p_secret }); return r ? toMine(r) : null; },
    async place(p, minutes, { address, notes }, photo) {
      const [r] = await rpc<Row[]>('place_request', { p_secret, p_lat: p.lat, p_lng: p.lng, p_minutes: minutes, p_address: address, p_notes: notes, p_photo: photo }, 40); // a photo can be slow on a weak signal
      return toMine(r);
    },
    async photo(id) { return rpc<string | null>('request_photo', { p_id: id }, 30); },
    async remove() { await rpc('remove_request', { p_secret }); },
    async block(id, reason) {
      await rpc('block_poster', { p_secret, p_id: id, p_reason: reason });
      localStorage.setItem('hides', '1');
      reload();
    },
  };
}
