import type { MapView, Pin, Point } from './types';
import { areaRadius, hereMarker, pinKey, pinMarker, reducedMotion } from './markers';

declare global { interface Window { gm_authFailure?: () => void; __mapReady?: () => void } }

/** Rejects if the map can't start; calls onFail if Google refuses it later (bad key, daily limit reached). */
export async function googleMap(el: HTMLElement, key: string, center: Point, zoom: number, onFail: () => void): Promise<MapView> {
  const previousAuthFailure = window.gm_authFailure;
  const previousMapReady = window.__mapReady;
  const originalError = console.error;
  let script: HTMLScriptElement | undefined;
  let timeout = 0;
  let loaded = false;
  let failed = false;
  let cleaned = false;
  let rejectLoad: ((reason: Error) => void) | undefined;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timeout);
    console.error = originalError;
    window.gm_authFailure = previousAuthFailure;
    window.__mapReady = previousMapReady;
    script?.remove();
  };
  const fail = (reason: string) => {
    if (failed) return;
    failed = true;
    onFail();
    cleanup();
    if (!loaded) rejectLoad?.(new Error(reason));
  };

  await new Promise<void>((resolve, reject) => {
    rejectLoad = reject;
    script = document.createElement('script');
    window.gm_authFailure = () => fail('Google Maps rejected this API key');
    window.__mapReady = () => {
      if (loaded || failed) return;
      loaded = true;
      clearTimeout(timeout);
      resolve();
    };
    console.error = (...args: unknown[]) => {
      originalError(...args);
      const message = args.map(String).join(' ');
      if (/Google Maps.*(?:MapError|UrlAuthenticationCommonError)/i.test(message)) {
        fail('Google Maps rejected this API key');
      }
    };
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__mapReady`;
    script.onerror = () => fail('Google Maps did not load');
    timeout = window.setTimeout(() => fail('Google Maps took too long'), 10_000);
    document.head.append(script);
  });

  let GMap: google.maps.MapsLibrary['Map'];
  let OverlayView: google.maps.MapsLibrary['OverlayView'];
  try {
    ({ Map: GMap, OverlayView } = (await google.maps.importLibrary('maps')) as google.maps.MapsLibrary);
  } catch (error) {
    fail('Google Maps library could not be initialised');
    throw error;
  }
  if (failed) throw new Error('Google Maps rejected this API key');

  const map = new GMap(el, { center, zoom, disableDefaultUI: true, clickableIcons: false, gestureHandling: 'greedy' });

  class Marker extends OverlayView {
    private div = document.createElement('div');
    constructor(private p: Point, content: HTMLElement, layer: number) {
      super();
      this.div.style.cssText = `position:absolute;pointer-events:none;z-index:${layer}`;
      this.div.append(content);
      OverlayView.preventMapHitsFrom(content);
      this.setMap(map);
    }
    onAdd() { this.getPanes()!.overlayMouseTarget.append(this.div); }
    draw() {
      const at = this.getProjection()?.fromLatLngToDivPixel(new google.maps.LatLng(this.p));
      const edge = this.getProjection()?.fromLatLngToDivPixel(new google.maps.LatLng(this.p.lat + areaRadius / 111_320, this.p.lng));
      if (at) { this.div.style.left = at.x + 'px'; this.div.style.top = at.y + 'px'; }
      if (at && edge) this.div.style.setProperty('--r', Math.abs(at.y - edge.y) + 'px');
    }
    onRemove() { this.div.remove(); }
    move(p: Point) { this.p = p; this.draw(); }
  }

  let zooming = 0;
  const stopZoom = () => clearInterval(zooming);
  el.addEventListener('pointerdown', stopZoom);
  el.addEventListener('wheel', stopZoom, { passive: true });

  let me: Marker | undefined;
  const pins = new Map<string, Marker>();
  return {
    setMe(p) { if (me) me.move(p); else me = new Marker(p, hereMarker(), 2); },
    setPins(list: Pin[]) {
      const keys = new Set(list.map(pinKey));
      for (const [key, m] of pins) if (!keys.has(key)) { m.setMap(null); pins.delete(key); }
      for (const p of list) if (!pins.has(pinKey(p))) pins.set(pinKey(p), new Marker(p, pinMarker(p), 1));
    },
    goTo(p, z) {
      stopZoom();
      const from = map.getZoom() ?? zoom;
      if (!z || from === z) return map.panTo(p);
      map.setCenter(p);
      if (from > z || reducedMotion()) return map.setZoom(z);
      // Start close enough that the last few steps read as one zoom in.
      if (from < z - 4) map.setZoom(z - 4);
      zooming = window.setInterval(() => {
        const next = (map.getZoom() ?? z) + 1;
        if (next >= z) stopZoom();
        if (next <= z) map.setZoom(next);
      }, 260);
    },
    // A map Google has refused may have no position yet.
    view: () => ({ center: map.getCenter()?.toJSON() ?? center, zoom: map.getZoom() ?? zoom }),
    destroy() { stopZoom(); cleanup(); el.replaceChildren(); el.removeAttribute('style'); },
  };
}
