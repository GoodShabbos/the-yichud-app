import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MapView, Point } from './types';
import { hereMarker, needMarker, reducedMotion } from './markers';

export function osmMap(el: HTMLElement, center: Point, zoom: number): MapView {
  const map = L.map(el, { zoomControl: false }).setView(center, zoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  const marker = (p: Point, html: HTMLElement, layer: number) =>
    L.marker(p, { icon: L.divIcon({ className: '', iconSize: [0, 0], html }), keyboard: false, interactive: false, zIndexOffset: layer * 10_000 }).addTo(map);
  let me: L.Marker | undefined;
  const dots = new Map<string, L.Marker>();
  return {
    setMe(p) { if (me) me.setLatLng(p); else me = marker(p, hereMarker(), 2); },
    setDots(list) {
      const ids = new Set(list.map((d) => d.id));
      for (const [id, m] of dots) if (!ids.has(id)) { m.remove(); dots.delete(id); }
      for (const d of list) if (!dots.has(d.id)) dots.set(d.id, marker(d, needMarker(d.id), 1));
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
