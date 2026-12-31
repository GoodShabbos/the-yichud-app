import type { Pin, Point } from './types';

/** These all sit in a zero-size box placed exactly on the map position. */
export function pinMarker({ id, exact, shomrim }: Pin): HTMLElement {
  return exact ? needMarker(id) : areaMarker(id, shomrim);
}
/** The circle's size on screen comes from --r, which only the Google map sets. The free map draws its own. */
function areaMarker(id: string, shomrim: number): HTMLElement {
  const d = document.createElement('div');
  d.className = 'area';
  const b = document.createElement('button');
  b.dataset.dot = id;
  b.textContent = shomrim ? `Shomer needed · ${shomrim} accepted` : 'Shomer needed';
  d.append(document.createElement('i'), b);
  return d;
}
export const pinKey = (p: Pin) => [p.id, p.exact, p.shomrim].join();
/** Metres. Always covers the true spot, which is at most 283 m from the middle of its square, plus the 60 m shift below. */
export const areaRadius = 360;
/** Requests in one square share a middle, so each is moved a little to keep its label tappable. */
export function spread<T extends Point & { id: string }>(a: T): Point {
  const angle = (parseInt(a.id.slice(0, 4), 16) / 65536) * 2 * Math.PI, metres = (parseInt(a.id.slice(4, 8), 16) / 65536) * 60;
  return { lat: a.lat + (metres * Math.sin(angle)) / 111_320, lng: a.lng + (metres * Math.cos(angle)) / (111_320 * Math.max(Math.cos((a.lat * Math.PI) / 180), 0.01)) };
}

function needMarker(id: string): HTMLElement {
  const b = document.createElement('button');
  b.className = 'dot need';
  b.dataset.dot = id;
  b.ariaLabel = 'Someone needs a Shomer. Show address';
  return b;
}
export function hereMarker(): HTMLElement {
  const d = document.createElement('div');
  d.className = 'here';
  d.innerHTML = `<i></i>
  <svg viewBox="0 0 32 42" width="38" height="50" aria-hidden="true"><path d="M16 41C16 41 2 26 2 16a14 14 0 1 1 28 0c0 10-14 25-14 25z" fill="#d7191c" stroke="#fff" stroke-width="2"/><circle cx="16" cy="16" r="5" fill="#fff"/></svg>
  <span>You are here</span>`;
  return d;
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
