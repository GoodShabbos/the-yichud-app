import type { Backend, Dot, MapView, MyDot, Point } from './types';
import { addressAt } from './address';
import { photoSrc, shrinkPhoto } from './photo';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const mainBtn = $<HTMLButtonElement>('main'), sheet = $<HTMLDialogElement>('sheet'), statusEl = $('status'), toastEl = $('toast');
const { VITE_GOOGLE_MAPS_KEYS, VITE_GOOGLE_MAPS_KEY, VITE_SUPABASE_URL: dbUrl, VITE_SUPABASE_PUBLISHABLE_KEY: dbKey } = import.meta.env;
// Keep the legacy single-key setting working, while allowing a comma/newline-separated key pool.
const mapsKeys = [...new Set([...(VITE_GOOGLE_MAPS_KEYS ?? '').split(/[\s,]+/), VITE_GOOGLE_MAPS_KEY ?? ''].map((key) => key.trim()).filter(Boolean))];

let map: MapView | undefined;
let dots: Dot[] = [];
let mine: MyDot | null = null;
let me: Point | undefined;
let busy = false;

// ---------- messages ----------
let toastTimer = 0;
let locationToast = false; // the message showing is about a location problem
function toast(text: string, seconds = 6) {
  toastEl.textContent = text;
  locationToast = false;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), seconds * 1000);
}

// ---------- opened from a shared link, such as /s/k3mx7p ----------
let shared = location.pathname.match(/^\/s\/([a-z0-9]{4,12})\/?$/)?.[1]; // until that request has been looked up
let focus: Point | undefined; // where the shared request is

// ---------- map ----------
const saved = JSON.parse(localStorage.getItem('last-place') ?? 'null') as Point | null;
const start = { center: saved ?? { lat: 30, lng: 10 }, zoom: saved ? 15 : 2 };

function show(m: MapView) {
  map = m;
  if (me) m.setMe(me);
  if (focus) m.goTo(focus, 17);
  else if (me && !shared) m.goTo(me, closeUp());
  draw();
  showFinding();
}
async function useFreeMap() {
  const at = map?.view() ?? start;
  map?.destroy();
  map = undefined;
  const { osmMap } = await import('./map-osm');
  // Google may have left its own error panel behind, so begin with a clean element.
  const fresh = $('map').cloneNode(false) as HTMLElement;
  $('map').replaceWith(fresh);
  show(osmMap(fresh, at.center, at.zoom));
}
async function startMap() {
  try {
    if (!mapsKeys.length) { await useFreeMap(); return; }
    const { googleMap } = await import('./map-google');
    const tryKey = async (index: number): Promise<void> => {
      if (index >= mapsKeys.length) { await useFreeMap(); return; }
      let failed = false;
      let displayed = false;
      let candidate: MapView | undefined;
      const fail = () => {
        if (failed) return;
        failed = true;
        if (candidate && displayed && map === candidate) {
          map = undefined;
          candidate.destroy();
          void tryKey(index + 1);
        }
      };
      try {
        candidate = await googleMap($('map'), mapsKeys[index], start.center, start.zoom, fail);
        if (failed) { candidate.destroy(); await tryKey(index + 1); return; }
        show(candidate);
        displayed = true;
      } catch {
        await tryKey(index + 1);
      }
    };
    await tryKey(0);
  } catch {
    // If the Google map module itself fails to load, still provide the free map.
    await useFreeMap();
  }
}

// ---------- location ----------
const locate = () => new Promise<GeolocationPosition>((ok, no) =>
  navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 5_000 }));

let accuracy = Infinity; // of the position the map last zoomed to, in metres
let follow = true; // until the person moves the map themselves
const closeUp = () => (accuracy <= 150 ? 17 : accuracy <= 1000 ? 15 : 13);
for (const type of ['pointerdown', 'wheel']) {
  document.addEventListener(type, (e) => { if ((e.target as Element).closest?.('#map')) follow = false; }, { passive: true, capture: true });
}

let latest: GeolocationPosition | undefined;
function gotPosition(p: GeolocationPosition) {
  const { coords } = latest = p;
  const first = !me;
  me = { lat: coords.latitude, lng: coords.longitude };
  localStorage.setItem('last-place', JSON.stringify(me));
  map?.setMe(me);
  if (first && locationToast) toastEl.hidden = true;
  // The first fix is often rough, so zoom again when a clearly better one arrives.
  if (!shared && !focus && (first || (follow && coords.accuracy < accuracy * 0.7))) {
    accuracy = coords.accuracy;
    map?.goTo(me, closeUp());
  }
  showFinding();
}

// The spinner covers the gap between location being allowed and the map zooming in.
let searching = true;
let permission: PermissionState | undefined;
function showFinding() {
  if (me && map) searching = false;
  $('finding').hidden = !searching || permission === 'prompt' || permission === 'denied' || !!shared || !!focus;
}
function locationProblem(e: unknown) {
  searching = false;
  showFinding();
  const denied = (e as GeolocationPositionError)?.code === 1;
  toast(denied ? 'Location is turned off for this app. Allow it in your browser or phone settings, then try again.'
               : "We couldn't find your location. Check that location is on, then try again.");
  locationToast = true;
}
let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  navigator.geolocation.watchPosition(gotPosition, (e) => { if (e.code === 1) watching = false; if (!me && searching) locationProblem(e); }, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 25_000 });
}

// ---------- details of a tapped dot ----------
const details = $<HTMLDialogElement>('details');
let openDot = '';
details.onclose = () => (openDot = '');
// Listens early because the maps stop taps on dots from travelling further.
document.addEventListener('click', (e) => {
  const id = (e.target as Element).closest?.<HTMLElement>('[data-dot]')?.dataset.dot;
  const dot = id && (mine?.id === id ? mine : dots.find((d) => d.id === id));
  if (dot && !busy) openDetails(dot);
}, true);

function openDetails(dot: Dot) {
  $('details-title').textContent = dot.id === mine?.id ? 'Your request' : 'Someone needs a Shomer';
  $('report-open').hidden = dot.id === mine?.id;
  $('details-address').textContent = dot.address || 'No address given';
  $('details-notes').textContent = dot.notes || 'No notes given';
  const image = $<HTMLImageElement>('details-image'), text = $('details-photo-text');
  $('details-photo').hidden = !dot.hasPhoto;
  image.hidden = true;
  image.removeAttribute('src');
  text.textContent = 'Loading photo…';
  if (dot.hasPhoto) {
    backend!.photo(dot.id).catch(() => null).then((photo) => {
      if (openDot !== dot.id) return;
      text.textContent = photo ? '' : "The photo didn't load. Close this and tap the dot to try again.";
      if (photo) { image.src = photoSrc(photo); image.hidden = false; }
    });
  }
  openDot = dot.id;
  if (!details.open) details.showModal();
}

$('sponsor-open').onclick = () => $<HTMLDialogElement>('sponsor').showModal();

// ---------- report or hide ----------
const report = $<HTMLDialogElement>('report'), reasons = report.querySelectorAll<HTMLButtonElement>('[data-reason]');
let reporting = '';
$('report-open').onclick = () => {
  reporting = openDot;
  details.close();
  $('report-hint').textContent = '';
  report.showModal();
};
reasons.forEach((b) => (b.onclick = async () => {
  const id = reporting, reason = b.dataset.reason || null;
  reasons.forEach((r) => (r.disabled = true));
  $('report-hint').textContent = 'Sending…';
  try {
    await backend!.block(id, reason);
    dots = dots.filter((d) => d.id !== id);
    report.close();
    draw();
    toast(reason ? "Thank you. Your report was sent, and you won't see this person's requests again." : "You won't see this person's requests again.");
  } catch { $('report-hint').textContent = "That didn't work. Check your connection and try again."; }
  reasons.forEach((r) => (r.disabled = false));
}));

// ---------- the link to a request ----------
const share = $<HTMLDialogElement>('share'), copyBtn = $('share-copy'), sendBtn = $('share-send');
const linkTo = (dot: Dot) => `${location.origin}/s/${dot.code}`;
function openShare(note = '') {
  if (!mine) return;
  $('share-link').textContent = linkTo(mine).replace(/^https?:\/\//, '');
  $('share-note').textContent = note;
  $('share-note').hidden = !note;
  copyBtn.textContent = 'Copy link';
  sendBtn.hidden = !navigator.share;
  copyBtn.classList.toggle('primary', !navigator.share);
  share.showModal();
}
sendBtn.onclick = () => { if (mine) navigator.share({ title: 'I need a Shomer', text: 'I need a Shomer', url: linkTo(mine) }).catch(() => {}); };
copyBtn.onclick = async () => {
  if (!mine) return;
  try { await navigator.clipboard.writeText(linkTo(mine)); copyBtn.textContent = 'Copied'; }
  catch { getSelection()?.selectAllChildren($('share-link')); copyBtn.textContent = 'Press and hold the link to copy it'; }
};
$('share-open').onclick = () => openShare();

function openShared() {
  const dot = [mine, ...dots].find((d) => d?.code === shared);
  shared = undefined;
  if (dot) {
    focus = { lat: dot.lat, lng: dot.lng };
    map?.goTo(focus, 17);
    openDetails(dot);
  } else {
    toast('This request has ended. It was removed or its time ran out.', 15);
    if (me) map?.goTo(me, closeUp());
  }
  showFinding();
}

// ---------- dots and button ----------
function draw() {
  const now = Date.now();
  const list = dots.filter((d) => d.endsAt > now);
  if (mine && !list.some((d) => d.id === mine!.id)) list.push(mine);
  map?.setDots(list);
  if (openDot && !list.some((d) => d.id === openDot)) { details.close(); toast('This request has been removed.'); }
}
function clock(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), pad = (n: number) => String(n).padStart(2, '0');
  return (h ? h + ':' + pad(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + pad(s % 60);
}
function render() {
  mainBtn.textContent = busy ? (mine ? 'Removing…' : 'Adding…') : mine ? 'Remove my position' : 'I need a Shomer';
  mainBtn.classList.toggle('active', !!mine);
  mainBtn.disabled = busy || !backend;
  $('live').hidden = !mine;
  if (mine) statusEl.textContent = mine.untilRemoved ? 'Visible to everyone' : `Visible to everyone · ${clock(mine.endsAt - Date.now())}`;
}
function tick() {
  if (mine && mine.endsAt <= Date.now() && !busy) { mine = null; share.close(); toast('Your position has been removed.'); }
  render();
  draw();
}

let backend: Backend | undefined;
let pending: Promise<GeolocationPosition> | undefined;

mainBtn.onclick = async () => {
  if (!backend || busy) return;
  if (!mine) {
    // Start finding the exact spot now, so the dot appears as soon as a time is chosen.
    openSheet();
    return;
  }
  busy = true; render();
  try {
    await backend.remove();
    dots = dots.filter((d) => d.id !== mine?.id);
    mine = null;
    toast('Your position has been removed.');
  } catch { toast("Your position wasn't removed. Check your connection and try again."); }
  busy = false; tick();
};

// ---------- address, then time ----------
const where = $<HTMLFormElement>('where'), when = $('when'), address = $<HTMLInputElement>('address'), notes = $<HTMLTextAreaElement>('notes'), hint = $('address-hint');
let typed = false; // never overwrite an address the person has edited
address.oninput = () => { typed = true; hint.textContent = ''; };

function step(time: boolean) {
  where.hidden = time;
  when.hidden = !time;
  sheet.setAttribute('aria-labelledby', time ? 'when-title' : 'where-title');
  if (sheet.open) $(time ? 'when-title' : 'where-title').focus();
}
function openSheet() {
  const located = pending = locate();
  step(false);
  checkNotes();
  notesHint.textContent = '';
  sheet.showModal();
  if (!typed) { address.value = ''; hint.textContent = 'Finding your address…'; }
  located.then(async (p) => {
    gotPosition(p);
    watch();
    if (typed) return;
    const found = await addressAt({ lat: p.coords.latitude, lng: p.coords.longitude }, mapsKeys);
    if (typed || pending !== located) return;
    address.value = found;
    hint.textContent = found ? "Please check this is right, and correct it if it isn't." : "We couldn't find your address. Please type it in.";
  }).catch((e) => {
    // No dot is possible without a location, so say so before they fill anything in.
    if (pending === located && sheet.open) { sheet.close(); locationProblem(e); }
  });
}
// Notes are required, so Continue stays off until there are some.
const notesHint = $('notes-hint');
function checkNotes() {
  const ok = !!notes.value.trim();
  $('continue').ariaDisabled = String(!ok);
  if (ok) notesHint.textContent = '';
  return ok;
}
notes.oninput = checkNotes;
where.onsubmit = (e) => {
  e.preventDefault();
  if (checkNotes()) return step(true);
  notesHint.textContent = 'Please say how to get in.';
  notes.focus();
};

const photoInput = $<HTMLInputElement>('photo'), takeBtn = $<HTMLButtonElement>('take-photo');
let photo: string | null = null;
function setPhoto(value: string | null) {
  photo = value;
  photoInput.value = '';
  takeBtn.disabled = false;
  takeBtn.lastElementChild!.textContent = 'Take a photo';
  takeBtn.hidden = !!value;
  $('photo-done').hidden = !value;
  if (value) $<HTMLImageElement>('photo-preview').src = photoSrc(value);
}

const camera = $<HTMLDialogElement>('camera'), view = $<HTMLVideoElement>('camera-view'), cameraText = $('camera-text');
const shutter = $<HTMLButtonElement>('camera-take'), choose = $('camera-choose');
let stream: MediaStream | undefined;
async function openCamera() {
  // Phones go straight to their own camera app, which takes better photos. Computers get a live view here.
  if (matchMedia('(pointer: coarse)').matches) return photoInput.click();
  view.hidden = shutter.hidden = choose.hidden = true;
  cameraText.textContent = 'Starting the camera…';
  camera.showModal();
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } } });
    if (!camera.open) return s.getTracks().forEach((t) => t.stop()); // cancelled while it was starting
    stream = s;
    view.srcObject = s;
    await view.play();
    cameraText.textContent = '';
    view.hidden = shutter.hidden = false;
  } catch (e) {
    if (!camera.open) return;
    cameraText.textContent = (e as Error).name === 'NotAllowedError'
      ? 'The camera is blocked for this site. Allow it in your browser settings, then try again.'
      : "We couldn't find a camera that's free to use.";
    choose.hidden = false;
  }
}
function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = undefined;
  view.srcObject = null;
}
// Close events wait until the page is next drawn, so Cancel and Escape turn the camera off themselves.
camera.oncancel = camera.onclose = stopCamera;
camera.querySelector('[data-close]')!.addEventListener('click', stopCamera);
shutter.onclick = async () => {
  try { setPhoto(await shrinkPhoto(view)); stopCamera(); camera.close(); }
  catch { cameraText.textContent = "That photo didn't work. Try again."; }
};
choose.onclick = () => { camera.close(); photoInput.click(); };
takeBtn.onclick = $('retake').onclick = () => void openCamera();
$('remove-photo').onclick = () => setPhoto(null);
photoInput.onchange = async () => {
  const file = photoInput.files?.[0];
  if (!file) return;
  takeBtn.disabled = true;
  takeBtn.lastElementChild!.textContent = 'Adding photo…';
  try { setPhoto(await shrinkPhoto(file)); }
  catch { setPhoto(null); takeBtn.lastElementChild!.textContent = "That photo didn't work. Try again"; }
};
$('back').onclick = () => step(false);
document.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog')!.close()));

async function request(minutes: number | null) {
  sheet.close();
  busy = true; render();
  let pos: GeolocationPosition;
  try {
    pos = await (pending ?? locate());
    // They may have spent a minute typing, so prefer a newer fix if it's at least as good.
    if (latest && latest.timestamp > pos.timestamp && latest.coords.accuracy <= pos.coords.accuracy) pos = latest;
    gotPosition(pos); watch();
  }
  catch (e) { busy = false; render(); return locationProblem(e); }
  try {
    mine = await backend!.place({ lat: pos.coords.latitude, lng: pos.coords.longitude }, minutes, { address: address.value.trim(), notes: notes.value.trim() }, photo);
    where.reset();
    setPhoto(null);
    typed = false;
    focus = undefined;
    map?.goTo(mine, closeUp());
    const m = Math.round(pos.coords.accuracy);
    openShare(m > 100 ? `Your device only knows where you are to within ${m > 1000 ? Math.round(m / 1000) + ' km' : m + ' m'}, so the dot may be slightly off.` : '');
  } catch (e) {
    // On a weak signal it can arrive even though the reply didn't.
    mine = await backend!.mine().catch(() => null);
    if (mine) openShare();
    else toast(/banned/.test(String(e)) ? "This device can't post because it broke the rules." : /too many/.test(String(e)) ? 'Too many requests in the last hour. Please try again later.' : "Your position wasn't added. Check your connection and try again.");
  }
  busy = false; tick();
}
sheet.querySelectorAll<HTMLButtonElement>('[data-minutes]').forEach((b) => (b.onclick = () => void request(b.dataset.minutes ? Number(b.dataset.minutes) : null)));
$('locate').onclick = async () => {
  follow = true;
  focus = undefined;
  if (me) map?.goTo(me, closeUp());
  else { searching = true; showFinding(); }
  try { const p = await locate(); accuracy = p.coords.accuracy; gotPosition(p); map?.goTo(me!, closeUp()); watch(); } catch (e) { if (!me) locationProblem(e); }
};

async function startBackend() {
  if (dbUrl && dbKey) backend = (await import('./backend-supabase')).supabaseBackend(dbUrl, dbKey);
  else { backend = (await import('./backend-demo')).demoBackend(); $('demo').hidden = false; }
  render();
  const loaded = new Promise<void>((done) =>
    backend!.subscribe((d) => { dots = d; draw(); done(); }, (ok) => ($('offline').hidden = ok)));

  const restore = async () => {
    if (busy) return;
    const had = mine;
    const found = await backend!.mine().catch(() => undefined);
    if (found === undefined || busy || mine !== had) return;
    mine = found;
    tick();
    if (mine && !had && !shared) toast('Your red dot is still showing. Remove it if you no longer need a Shomer.');
  };
  await restore();
  if (shared) void loaded.then(openShared);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void restore(); });
}

void startMap();
watch();
// Location switched on later, in the browser or phone settings: zoom in without a reload.
navigator.permissions?.query({ name: 'geolocation' })
  .then((p) => {
    permission = p.state;
    showFinding();
    p.onchange = () => {
      permission = p.state;
      if (p.state === 'granted') { searching = !me; watch(); }
      showFinding();
    };
  }).catch(showFinding);
void startBackend();
setInterval(tick, 1000);
