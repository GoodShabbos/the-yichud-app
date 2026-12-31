import type { Area, Backend, Dot, Helper, MapView, MyDot, Pin, Point, Shmira } from './types';
import { addressAt } from './address';
import { photoSrc, shrinkPhoto } from './photo';
// Keep startup modules in the entry bundle: a missing lazy chunk can receive the Worker SPA's HTML fallback instead of JavaScript.
import { googleMap } from './map-google';
import { osmMap } from './map-osm';
import { supabaseBackend } from './backend-supabase';
import { demoBackend } from './backend-demo';
import { areaRadius, spread } from './markers';
import { canAskPush, renewPush, turnOnPush } from './push';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const mainBtn = $<HTMLButtonElement>('main'), sheet = $<HTMLDialogElement>('sheet'), statusEl = $('status'), toastEl = $('toast');
const { VITE_GOOGLE_MAPS_KEYS, VITE_GOOGLE_MAPS_KEY, VITE_SUPABASE_URL: dbUrl, VITE_SUPABASE_PUBLISHABLE_KEY: dbKey } = import.meta.env;
// Keep the legacy single-key setting working, while allowing a comma/newline-separated key pool.
const mapsKeys = [...new Set([...(VITE_GOOGLE_MAPS_KEYS ?? '').split(/[\s,]+/), VITE_GOOGLE_MAPS_KEY ?? ''].map((key) => key.trim()).filter(Boolean))];

let map: MapView | undefined;
let areas: Area[] = [];
let areasLoaded = false;
let mine: MyDot | null = null;
let helpers: Helper[] = []; // who accepted my request
let shmiras: Shmira[] = []; // requests I accepted
let linked: (Dot & { code: string }) | undefined; // opened from someone's link
let me: Point | undefined;
let busy = false;

// ---------- messages ----------
let toastTimer = 0;
let keepUntil = 0; // a finished job is announced in full before anything about location
let locationToast = false; // the message showing is about a location problem
function toast(text: string, seconds = 6, view?: () => void) {
  toastEl.textContent = text;
  if (view) {
    const b = document.createElement('button');
    b.textContent = 'View';
    b.onclick = () => { toastEl.hidden = true; view(); };
    toastEl.append(b);
  }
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
function useFreeMap() {
  const at = map?.view() ?? start;
  map?.destroy();
  map = undefined;
  // Google may have left its own error panel behind, so begin with a clean element.
  const fresh = $('map').cloneNode(false) as HTMLElement;
  $('map').replaceWith(fresh);
  show(osmMap(fresh, at.center, at.zoom));
}
async function startMap() {
  if (!mapsKeys.length) { useFreeMap(); return; }
  const tryKey = async (index: number): Promise<void> => {
    if (index >= mapsKeys.length) { useFreeMap(); return; }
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
  nearby();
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
  if (Date.now() < keepUntil) return void setTimeout(() => { if (!me) locationProblem(e); }, keepUntil - Date.now());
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
  if (id && !busy) openDetails(id);
}, true);

const exactOf = (id: string): Dot | undefined =>
  (mine?.id === id ? mine : shmiras.find((s) => s.id === id)?.dot ?? (linked?.id === id ? linked : undefined));
const nameInput = $<HTMLInputElement>('name'), acceptHint = $('accept-hint'), acceptBtn = $<HTMLButtonElement>('accept-go'), leaveBtn = $<HTMLButtonElement>('leave');
nameInput.value = localStorage.getItem('name') ?? '';

let photoFor = ''; // the photo already showing, so live changes don't reload it
function openDetails(id: string) {
  openDot = id;
  acceptHint.textContent = '';
  photoFor = '';
  renderDetails();
  showNotifyButtons();
  if (!details.open) details.showModal();
}
function renderDetails() {
  const id = openDot, dot = exactOf(id), shmira = shmiras.find((s) => s.id === id), own = mine?.id === id;
  const count = areas.find((a) => a.id === id)?.shomrim ?? 0;
  $('details-title').textContent = own ? 'Your request' : shmira?.dot ? "You're the Shomer" : 'Someone needs a Shomer';
  $('details-text').textContent = own ? 'Everyone sees your general area. Shomrim who accept see these details.'
    : shmira?.removed ? 'The person asking has removed you from this shmira.'
    : shmira ? 'Please go to the address below. The app will tell you when the job is complete.'
    : (dot ? '' : 'They are somewhere in this area. Accept the shmira to see exactly where. ')
      + (count ? `${count === 1 ? '1 Shomer has' : count + ' Shomrim have'} already accepted, and you can still join.` : 'Nobody has accepted yet.');
  $('accept').hidden = own || !!shmira;
  leaveBtn.hidden = !shmira?.dot;
  $('report-open').hidden = own;
  $('details-exact').hidden = !dot;
  if (!dot) { photoFor = ''; return; }
  $('details-address').textContent = dot.address || 'No address given';
  $('details-notes').textContent = dot.notes || 'No notes given';
  const go = $<HTMLAnchorElement>('details-directions');
  go.hidden = own;
  go.href = `https://www.google.com/maps/dir/?api=1&destination=${dot.lat},${dot.lng}`;
  $('details-photo').hidden = !dot.hasPhoto;
  if (photoFor === id) return;
  photoFor = id;
  const image = $<HTMLImageElement>('details-image'), text = $('details-photo-text');
  image.hidden = true;
  image.removeAttribute('src');
  text.textContent = 'Loading photo…';
  if (dot.hasPhoto) {
    backend!.photo(id, linked?.id === id ? linked.code : undefined).catch(() => null).then((photo) => {
      if (openDot !== id || photoFor !== id) return;
      text.textContent = photo ? '' : "The photo didn't load. Close this and tap the dot to try again.";
      if (photo) { image.src = photoSrc(photo); image.hidden = false; }
    });
  }
}

// ---------- accepting a shmira ----------
$('accept').onsubmit = async (e) => {
  e.preventDefault();
  const id = openDot, name = nameInput.value.trim();
  if (!name) { acceptHint.textContent = 'Please enter your first name.'; nameInput.focus(); return; }
  localStorage.setItem('name', name);
  acceptBtn.disabled = true;
  acceptHint.textContent = 'Accepting…';
  try {
    await backend!.accept(id, name);
    acceptHint.textContent = '';
    await refreshPeople();
    const dot = exactOf(id);
    if (dot) { focus = { lat: dot.lat, lng: dot.lng }; map?.goTo(focus, 17); }
  } catch (err) {
    acceptHint.textContent = /too many/.test(String(err)) ? "You've accepted too many in the last hour. Please try again later."
      : /not available/.test(String(err)) ? 'This request is no longer available to you.'
      : /banned/.test(String(err)) ? "This device can't accept because it broke the rules."
      : "That didn't work. Check your connection and try again.";
  }
  acceptBtn.disabled = false;
};
leaveBtn.onclick = async () => {
  const id = openDot;
  leaveBtn.disabled = true;
  try {
    await backend!.leave(id);
    shmiras = shmiras.filter((s) => s.id !== id);
    remember();
    details.close();
    toast("You've left this shmira.");
    draw();
  } catch { toast("That didn't work. Check your connection and try again."); details.close(); }
  leaveBtn.disabled = false;
};
// Kept so that a job which finishes while the app is closed is still announced next time.
const store = 'shmiras' + (new URLSearchParams(location.search).get('user') ?? ''); // test mode can act as several people
const remember = () => localStorage.setItem(store, JSON.stringify(shmiras.filter((s) => s.dot).map((s) => s.id)));
const remembered = () => JSON.parse(localStorage.getItem(store) ?? '[]') as string[];

// ---------- the people involved in my request, and the requests I accepted ----------
let peopleCheck = 0;
async function refreshPeople() {
  const check = ++peopleCheck, forDot = mine?.id;
  try {
    const [h, s] = await Promise.all([forDot ? backend!.helpers() : [], backend!.shmiras()]);
    if (check !== peopleCheck || mine?.id !== forDot) return; // a newer check is on its way
    const arrived = h.filter((x) => !helpers.some((y) => y.id === x.id));
    const lost = s.some((x) => x.removed && shmiras.some((y) => y.id === x.id && y.dot));
    // Anything accepted earlier that no longer exists has finished.
    const finished = remembered().some((id) => !s.some((x) => x.id === id));
    helpers = h;
    shmiras = s;
    remember();
    draw();
    renderHelpers();
    if (finished) jobDone();
    else if (lost) toast('The person asking has removed you from the shmira.', 10);
    else if (arrived.length) toast(`${arrived.map((x) => x.name).join(', ')} accepted your shmira.`, 12, openHelpers);
  } catch { signature = ''; /* the next update tries again */ }
}
const jobDone = () => { details.close(); keepUntil = Date.now() + 8000; toast('The shmira is complete. Thank you for helping.', 15); };
let signature = '';
function peopleChanged() {
  const now = areas.filter((a) => a.id === mine?.id || shmiras.some((s) => s.id === a.id)).map((a) => a.id + a.rev).sort().join();
  if (now === signature) return;
  signature = now;
  void refreshPeople();
}

const helpersBox = $<HTMLDialogElement>('helpers');
function openHelpers() {
  if (!mine) return;
  $('helpers-hint').textContent = '';
  renderHelpers();
  showNotifyButtons();
  if (!helpersBox.open) helpersBox.showModal();
}
$('helpers-open').onclick = openHelpers;
function renderHelpers() {
  $('helpers-text').textContent = helpers.length
    ? "They can see your exact location and details. We don't check who people are, so ask their name before you let them in."
    : 'Nobody has accepted yet. Your area stays on the map until the job is complete.';
  $('helpers-list').replaceChildren(...helpers.map((h) => {
    const li = document.createElement('li'), name = document.createElement('span');
    const remove = document.createElement('button'), flag = document.createElement('button');
    name.textContent = h.name;
    remove.textContent = 'Remove';
    remove.ariaLabel = `Remove ${h.name}`;
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await backend!.removeHelper(h.id, null);
        $('helpers-hint').textContent = `${h.name} was removed. They may already have seen your details.`;
        await refreshPeople();
      } catch { remove.disabled = false; $('helpers-hint').textContent = "That didn't work. Check your connection and try again."; }
    };
    flag.textContent = 'Report';
    flag.ariaLabel = `Report ${h.name}`;
    flag.className = 'plain';
    flag.onclick = () => { helpersBox.close(); openReport(h.id, true); };
    li.append(name, remove, flag);
    return li;
  }));
}

// ---------- requests near me ----------
const alerted = new Set<string>();
function nearby() {
  if (!me || !areasLoaded || busy || shared || document.querySelector('dialog[open]')) return;
  for (const a of areas) {
    if (a.id === mine?.id || shmiras.some((s) => s.id === a.id)) continue;
    const metres = Math.hypot((a.lat - me.lat) * 111_320, (a.lng - me.lng) * 111_320 * Math.cos((me.lat * Math.PI) / 180));
    const inside = metres <= areaRadius;
    if (metres > 1500 || alerted.has(a.id + inside) || (!inside && alerted.has(a.id + true))) continue;
    alerted.add(a.id + inside);
    return toast(inside ? 'Someone in this area needs a Shomer.' : 'Someone nearby needs a Shomer.', 15, () => {
      if (!areas.some((x) => x.id === a.id)) return;
      follow = false;
      map?.goTo(spread(a), 15);
      openDetails(a.id);
    });
  }
}

// ---------- notifications ----------
const notifyButtons = document.querySelectorAll<HTMLButtonElement>('.notify-on');
function showNotifyButtons() {
  notifyButtons.forEach((b) => (b.hidden = !canAskPush(backend) || (b.closest('dialog') === details && !shmiras.some((s) => s.id === openDot && s.dot))));
}
notifyButtons.forEach((b) => (b.onclick = async () => {
  b.disabled = true;
  const label = b.textContent;
  b.textContent = 'Turning on…';
  const ok = await turnOnPush(backend!).catch(() => false);
  b.textContent = ok ? 'Notifications are on' : "Notifications couldn't be turned on";
  setTimeout(() => { b.disabled = false; b.textContent = label; showNotifyButtons(); }, 2500);
}));

$('sponsor-open').onclick = () => $<HTMLDialogElement>('sponsor').showModal();

// ---------- report or hide ----------
const report = $<HTMLDialogElement>('report'), reasons = report.querySelectorAll<HTMLButtonElement>('[data-reason]');
let reporting = { id: '', helper: false };
function openReport(id: string, helper: boolean) {
  reporting = { id, helper };
  $('report-text').textContent = helper ? "They'll be removed, and can't accept your requests again. They won't be told you reported them."
    : "You won't see this person's requests again. They won't be told.";
  $('report-hide').hidden = helper;
  $('report-hint').textContent = '';
  report.showModal();
}
$('report-open').onclick = () => { const id = openDot; details.close(); openReport(id, false); };
reasons.forEach((b) => (b.onclick = async () => {
  const { id, helper } = reporting, reason = b.dataset.reason || null;
  reasons.forEach((r) => (r.disabled = true));
  $('report-hint').textContent = 'Sending…';
  try {
    if (helper) {
      await backend!.removeHelper(id, reason);
      report.close();
      await refreshPeople();
      toast('Thank you. Your report was sent, and they were removed.');
    } else {
    await backend!.block(id, reason);
    areas = areas.filter((d) => d.id !== id);
    shmiras = shmiras.filter((d) => d.id !== id);
    remember();
    report.close();
    draw();
    toast(reason ? "Thank you. Your report was sent, and you won't see this person's requests again." : "You won't see this person's requests again.");
    }
  } catch { $('report-hint').textContent = "That didn't work. Check your connection and try again."; }
  reasons.forEach((r) => (r.disabled = false));
}));

// ---------- the link to a request ----------
const share = $<HTMLDialogElement>('share'), copyBtn = $('share-copy'), sendBtn = $('share-send');
const linkTo = (dot: MyDot) => `${location.origin}/s/${dot.code}`;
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

async function openShared() {
  const code = shared!;
  let dot: Dot | null;
  try { dot = await backend!.openLink(code); }
  catch { shared = undefined; showFinding(); return toast("The link didn't open. Check your connection and try again.", 15); }
  shared = undefined;
  if (dot) {
    if (dot.id !== mine?.id) linked = { ...dot, code };
    focus = { lat: dot.lat, lng: dot.lng };
    map?.goTo(focus, 17);
    draw();
    openDetails(dot.id);
  } else {
    toast('This request has ended. It was removed or its time ran out.', 15);
    if (me) map?.goTo(me, closeUp());
  }
  showFinding();
}

// ---------- pins and button ----------
function draw() {
  const now = Date.now();
  const live = areas.filter((a) => a.endsAt > now);
  const pins: Pin[] = live.map((a) => {
    const dot = exactOf(a.id);
    return dot ? { id: a.id, lat: dot.lat, lng: dot.lng, exact: true, shomrim: 0 } : { id: a.id, ...spread(a), exact: false, shomrim: a.shomrim };
  });
  if (mine && !pins.some((p) => p.id === mine!.id)) pins.push({ id: mine.id, lat: mine.lat, lng: mine.lng, exact: true, shomrim: 0 });
  map?.setPins(pins);
  if (!areasLoaded) return;
  if (shmiras.some((s) => !live.some((a) => a.id === s.id))) {
    const done = shmiras.some((s) => s.dot && !live.some((a) => a.id === s.id));
    shmiras = shmiras.filter((s) => live.some((a) => a.id === s.id));
    remember();
    if (done) return jobDone();
  }
  if (openDot && !pins.some((p) => p.id === openDot)) { details.close(); toast('This request has ended.'); }
  else if (openDot) renderDetails();
}
function clock(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), pad = (n: number) => String(n).padStart(2, '0');
  return (h ? h + ':' + pad(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + pad(s % 60);
}
function render() {
  mainBtn.textContent = busy ? (mine ? 'Finishing…' : 'Adding…') : mine ? 'Job complete' : 'I need a Shomer';
  mainBtn.classList.toggle('active', !!mine);
  mainBtn.disabled = busy || !backend;
  $('live').hidden = !mine;
  $('helpers-open').textContent = helpers.length ? `Shomrim (${helpers.length})` : 'Shomrim';
  if (mine) statusEl.textContent = mine.untilRemoved ? 'Your area is live' : `Your area is live · ${clock(mine.endsAt - Date.now())}`;
}
function endMine() {
  areas = areas.filter((a) => a.id !== mine?.id);
  mine = null;
  helpers = [];
  share.close();
  helpersBox.close();
}
function tick() {
  if (mine && mine.endsAt <= Date.now() && !busy) { endMine(); toast('Your time ran out, so your request has ended.'); }
  render();
  draw();
  nearby();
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
    const told = helpers.length > 0;
    endMine();
    toast(told ? 'Job complete. Your request has ended and your Shomrim are being told.' : 'Your request has ended.');
  } catch { toast("Your request hasn't ended yet. Check your connection and try again."); }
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
    openShare(m > 100 ? `Your device only knows where you are to within ${m > 1000 ? Math.round(m / 1000) + ' km' : m + ' m'}, so the spot your Shomer sees may be slightly off.` : '');
  } catch (e) {
    // On a weak signal it can arrive even though the reply didn't.
    mine = await backend!.mine().catch(() => null);
    if (mine) openShare();
    else toast(/banned/.test(String(e)) ? "This device can't post because it broke the rules." : /too many/.test(String(e)) ? 'Too many requests in the last hour. Please try again later.' : "Your request wasn't added. Check your connection and try again.");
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
  if (dbUrl && dbKey) backend = supabaseBackend(dbUrl, dbKey);
  else { backend = demoBackend(); $('demo').hidden = false; }
  render();
  const loaded = new Promise<void>((done) =>
    backend!.subscribe((a) => { areas = a; areasLoaded = true; draw(); peopleChanged(); nearby(); done(); }, (ok) => ($('offline').hidden = ok)));

  const restore = async () => {
    if (busy) return;
    const had = mine;
    const found = await backend!.mine().catch(() => undefined);
    if (found === undefined || busy || mine !== had) return;
    mine = found;
    tick();
    void refreshPeople();
    if (mine && !had && !shared) toast('Your request is still live. Tap Job complete if you no longer need a Shomer.');
  };
  await restore();
  renewPush(backend);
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
