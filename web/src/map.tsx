// Карта Leaflet: отдельный файл, чтобы библиотека карты не грузилась вместе с первым экраном (см. MapView в ui.tsx).
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { t, useApp } from './core';
import type { MapMarker, MapRoute } from './ui';

function MapView({ routes, markers, height = 320, fitKey }: { routes: MapRoute[]; markers: MapMarker[]; height?: number; fitKey?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  const whole = useRef<L.LatLngBounds | null>(null);
  const [near, setNear] = useState(false);
  const tiles = useApp().meta.tiles;
  const truck = markers.find((mk) => mk.kind === 'truck')?.pos;

  useEffect(() => {
    // на телефоне один палец листает страницу, карту двигают двумя — иначе под ней не прокрутить экран
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    const m = L.map(el.current!, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, zoomAnimation: false, markerZoomAnimation: false, dragging: !touch }).setView([48, 68], 5);
    L.tileLayer(tiles.url, { maxZoom: 18, attribution: tiles.attribution }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current!);
    return () => {
      ro.disconnect();
      m.stop(); // прерываем анимацию, иначе Leaflet обратится к уже удалённой карте
      m.remove();
    };
  }, []);

  useEffect(() => {
    const m = map.current!;
    const g = layer.current!;
    g.clearLayers();
    const all: [number, number][] = [];
    for (const r of routes) {
      if (r.pts.length < 2) continue;
      L.polyline(r.pts, { color: r.color || '#2d5bb9', weight: r.weight || 4, opacity: 0.85, dashArray: r.dashed ? '6 8' : undefined }).addTo(g);
      all.push(...r.pts);
    }
    for (const mk of markers) {
      const icon = L.divIcon({ className: '', html: `<div class="mk mk-${mk.kind}">${mk.kind === 'truck' ? '🚚' : ''}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] });
      const marker = L.marker(mk.pos, { icon, zIndexOffset: mk.kind === 'truck' ? 1000 : 0 }).addTo(g);
      if (mk.label) {
        // подпись — только текстом: строка, переданная в Leaflet как есть, становится разметкой страницы
        const tip = document.createElement('span');
        tip.textContent = mk.label;
        marker.bindTooltip(tip, { direction: 'top', offset: [0, -10] });
      }
      all.push(mk.pos);
    }
    const key = fitKey ?? String(all.length);
    whole.current = all.length ? L.latLngBounds(all).pad(0.15) : null;
    if (whole.current && fitted.current !== key) {
      fitted.current = key;
      setNear(false);
      m.fitBounds(whole.current, { maxZoom: 10, animate: false });
    }
  }, [routes, markers, fitKey]);

  // карта рейса открывается на весь путь — на тысяче километров движения машины не видно
  const zoom = () => {
    if (near && whole.current) map.current!.fitBounds(whole.current, { maxZoom: 10, animate: false });
    else if (truck) map.current!.setView(truck, 15, { animate: false });
    setNear(!near);
  };
  return (
    <div className="map-wrap">
      <div ref={el} className="map" style={{ height }} data-hint={t('Двигайте карту двумя пальцами')} />
      {truck && <button type="button" className="map-zoom" onClick={zoom}>{near ? t('Весь маршрут') : t('Показать машину')}</button>}
    </div>
  );
}

export default MapView;
