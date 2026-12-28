/** Both sit in a zero-size box placed exactly on the map position. */
export function needMarker(id: string): HTMLElement {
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
