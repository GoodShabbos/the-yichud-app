import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MapView, Pin, Point } from './types';
import { areaRadius, hereMarker, pinKey, pinMarker, reducedMotion } from './markers';

export function osmMap(el: HTMLElement, center: Point, zoom: number): MapView {
  const map = L.map(el, { zoomControl: false }).setView(center, zoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const marker = (p: Point, html: HTMLElement, layer: number) =>
    L.marker(p, { icon: L.divIcon({ className: '', iconSize: [0, 0], html }), keyboard: false, interactive: false, zIndexOffset: layer * 10_000 }).addTo(map);
  let me: L.Marker | undefined;
  const pins = new Map<string, L.Layer[]>();
  return {
    setMe(p) { if (me) me.setLatLng(p); else me = marker(p, hereMarker(), 2); },
    setPins(list: Pin[]) {
      const keys = new Set(list.map(pinKey));
      for (const [key, layers] of pins) if (!keys.has(key)) { layers.forEach((l) => l.remove()); pins.delete(key); }
      for (const p of list) if (!pins.has(pinKey(p))) {
        const layers: L.Layer[] = [marker(p, pinMarker(p), 1)];
        if (!p.exact) layers.push(L.circle(p, { radius: areaRadius, className: 'area-circle', interactive: false, color: '#d7191c', weight: 2, fillOpacity: .16 }).addTo(map));
        pins.set(pinKey(p), layers);
      }
    },
    goTo(p, z) {
      if (!z || reducedMotion()) { map.setView(p, z ?? map.getZoom()); return; }
      if (map.getZoom() < z - 4 || !map.getBounds().contains(p)) map.setView(p, z - 4, { animate: false });
      map.flyTo(p, z, { duration: 1.1 });
    },
    view: () => ({ center: map.getCenter(), zoom: map.getZoom() }),
    destroy() { map.remove(); },
  };
}
