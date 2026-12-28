import type { Backend, MyDot } from './types';
import { deviceSecret } from './device';

/** Test mode: shares dots between tabs of one browser. Add ?user=2 to act as someone else. */
export function demoBackend(): Backend {
  const me = deviceSecret('-demo' + (new URLSearchParams(location.search).get('user') ?? ''));
  type Row = MyDot & { owner: string; photo: string | null };
  const read = () => (JSON.parse(localStorage.getItem('demo-dots') ?? '[]') as Row[]).filter((d) => d.endsAt > Date.now());
  const hidden = () => JSON.parse(localStorage.getItem('demo-hides' + me) ?? '[]') as string[];
  let notify = () => {};
  const write = (rows: Row[]) => { localStorage.setItem('demo-dots', JSON.stringify(rows)); notify(); };
  return {
    subscribe(onDots, onOnline) {
      notify = () => onDots(read().filter((d) => !hidden().includes(d.owner)));
      addEventListener('storage', notify);
      onOnline(true);
      notify();
    },
    async mine() { return read().find((d) => d.owner === me) ?? null; },
    async place(p, minutes, details, photo) {
      const row: Row = { ...p, ...details, id: crypto.randomUUID(), code: Math.random().toString(36).slice(2, 8), hasPhoto: !!photo, photo, owner: me, untilRemoved: minutes === null, endsAt: Date.now() + (minutes ?? 720) * 60_000 };
      write([...read().filter((d) => d.owner !== me), row]);
      return row;
    },
    async photo(id) { return read().find((d) => d.id === id)?.photo ?? null; },
    async remove() { write(read().filter((d) => d.owner !== me)); },
    async block(id) {
      const owner = read().find((d) => d.id === id)?.owner;
      if (owner) localStorage.setItem('demo-hides' + me, JSON.stringify([...hidden(), owner]));
      notify();
    },
  };
}
