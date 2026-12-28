import type { Dot, MapView, Point } from './types';
import { hereMarker, needMarker, reducedMotion } from './markers';

declare global { interface Window { gm_authFailure?: () => void; __mapReady?: () => void } }

/** Rejects if the map can't start; calls onFail if Google refuses it later (bad key, daily limit reached). */
export async function googleMap(el: HTMLElement, key: string, center: Point, zoom: number, onFail: () => void): Promise<MapView> {
  window.gm_authFailure = onFail;
  // Google only reports some failures, such as the daily limit, in the console.
  const original = console.error;
  console.error = (...args: unknown[]) => {
    original(...args);
    if (/Google Maps.*(MapError|UrlAuthenticationCommonError)/s.test(String(args[0]))) onFail();
  };

  await new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    window.__mapReady = resolve;
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__mapReady`;
    s.onerror = () => reject(new Error('Google Maps did not load'));
    setTimeout(() => reject(new Error('Google Maps took too long')), 10_000);
    document.head.append(s);
  });
  const { Map: GMap, OverlayView } = (await google.maps.importLibrary('maps')) as google.maps.MapsLibrary;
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
      if (at) { this.div.style.left = at.x + 'px'; this.div.style.top = at.y + 'px'; }
    }
    onRemove() { this.div.remove(); }
    move(p: Point) { this.p = p; this.draw(); }
  }

  let zooming = 0;
  const stopZoom = () => clearInterval(zooming);
  el.addEventListener('pointerdown', stopZoom);
  el.addEventListener('wheel', stopZoom, { passive: true });

  let me: Marker | undefined;
  const dots = new Map<string, Marker>();
  return {
    setMe(p) { if (me) me.move(p); else me = new Marker(p, hereMarker(), 2); },
    setDots(list: Dot[]) {
      const ids = new Set(list.map((d) => d.id));
      for (const [id, m] of dots) if (!ids.has(id)) { m.setMap(null); dots.delete(id); }
      for (const d of list) if (!dots.has(d.id)) dots.set(d.id, new Marker(d, needMarker(d.id), 1));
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
    destroy() { stopZoom(); console.error = original; el.replaceChildren(); el.removeAttribute('style'); },
  };
}
