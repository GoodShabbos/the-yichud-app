import type { Backend, Dot, MyDot, Point } from './types';
import { deviceSecret } from './device';

/** The same fixed squares as private.area in the database. */
function areaOf(p: Point): Point {
  const lat = (Math.floor(p.lat / 0.0036) + 0.5) * 0.0036;
  const step = 0.0036 / Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
  return { lat, lng: (Math.floor(p.lng / step) + 0.5) * step };
}

/** Test mode: shares requests between tabs of one browser. Add ?user=2 to act as someone else. */
export function demoBackend(): Backend {
  const me = deviceSecret('-demo' + (new URLSearchParams(location.search).get('user') ?? ''));
  type Person = { id: string; who: string; name: string; removed: boolean };
  type Row = MyDot & { owner: string; photo: string | null; people: Person[]; rev: number };
  const read = () => (JSON.parse(localStorage.getItem('demo-requests') ?? '[]') as Row[]).filter((d) => d.endsAt > Date.now());
  const hidden = () => JSON.parse(localStorage.getItem('demo-hides' + me) ?? '[]') as string[];
  const exact = ({ id, lat, lng, address, notes, hasPhoto, endsAt }: Row): Dot => ({ id, lat, lng, address, notes, hasPhoto, endsAt });
  let notify = () => {};
  const write = (rows: Row[]) => { localStorage.setItem('demo-requests', JSON.stringify(rows)); notify(); };
  const change = (find: (r: Row) => boolean, edit: (r: Row) => void) => {
    const rows = read(), row = rows.find(find);
    if (!row) throw new Error('not available');
    edit(row); row.rev++;
    write(rows);
  };
  return {
    subscribe(onAreas, onOnline) {
      notify = () => onAreas(read().filter((d) => !hidden().includes(d.owner))
        .map((d) => ({ id: d.id, ...areaOf(d), endsAt: d.endsAt, rev: d.rev, shomrim: d.people.filter((p) => !p.removed).length })));
      addEventListener('storage', () => notify());
      onOnline(true);
      notify();
    },
    async mine() { return read().find((d) => d.owner === me) ?? null; },
    async place(p, minutes, details, photo) {
      const row: Row = { ...p, ...details, id: crypto.randomUUID(), code: Math.random().toString(36).slice(2, 12), hasPhoto: !!photo, photo, owner: me, people: [], rev: 0, untilRemoved: minutes === null, endsAt: Date.now() + (minutes ?? 720) * 60_000 };
      write([...read().filter((d) => d.owner !== me), row]);
      return row;
    },
    async remove() { write(read().filter((d) => d.owner !== me)); },
    async helpers() { return read().find((d) => d.owner === me)?.people.filter((p) => !p.removed).map(({ id, name }) => ({ id, name })) ?? []; },
    async removeHelper(id) { change((r) => r.owner === me, (r) => { for (const p of r.people) if (p.id === id) p.removed = true; }); },
    async accept(id, name) { change((r) => r.id === id, (r) => { if (!r.people.some((p) => p.who === me)) r.people.push({ id: crypto.randomUUID(), who: me, name, removed: false }); }); },
    async leave(id) { change((r) => r.id === id, (r) => { r.people = r.people.filter((p) => p.who !== me || p.removed); }); },
    async shmiras() {
      return read().flatMap((r) => r.people.filter((p) => p.who === me).map((p) => ({ id: r.id, removed: p.removed, dot: p.removed ? null : exact(r) })));
    },
    async openLink(code) { const r = read().find((d) => d.code === code); return r ? exact(r) : null; },
    async photo(id) { return read().find((d) => d.id === id)?.photo ?? null; },
    async block(id) {
      const owner = read().find((d) => d.id === id)?.owner;
      if (owner) localStorage.setItem('demo-hides' + me, JSON.stringify([...hidden(), owner]));
      notify();
    },
  };
}
