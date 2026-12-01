import { grades } from './analysis.mjs';

const L = window.L;
const palette = ['#6bbbc8', '#95cdb7', '#c9d99a', '#f0d278', '#ffb264', '#ff874f', '#fa603f', '#ee4436'];
const trailColors = { green: '#7ada9b', blue: '#7cc9f6', red: '#fa9183', black: '#e3e8e8', double: '#d9b4ef', other: '#efc67a', unknown: '#a3b7b6' };

function heatStrokes(analysis) {
  const bySegment = new Map();
  const peak = [...analysis.heatCells.values()].sort((a, b) => a-b);
  const scale = Math.max(2, peak[Math.floor(peak.length*.98)] || 1);
  for (const { points, key } of analysis.passes) {
    const projected = points.map(analysis.project);
    for (let i = 1; i < points.length; i++) {
      const a = projected[i-1];
      const b = projected[i];
      const first = `${Math.round(a[0]/10)},${Math.round(a[1]/10)}`;
      const second = `${Math.round(b[0]/10)},${Math.round(b[1]/10)}`;
      const id = first < second ? `${first};${second}` : `${second};${first}`;
      const x = (a[0]+b[0])/2;
      const y = (a[1]+b[1])/2;
      const count = analysis.heatCells.get(`${Math.floor(x/28)},${Math.floor(y/28)}`) || 1;
      const level = Math.min(palette.length-1, Math.round(Math.pow((count-1)/(scale-1), .68) * (palette.length-1)));
      const prior = bySegment.get(id);
      if (!prior || level > prior.level) bySegment.set(id, { a: points[i-1], b: points[i], key, level });
    }
  }
  return [...bySegment.values()];
}

const HeatLayer = L.Layer.extend({
  initialize() {
    this.strokes = [];
    this.mode = 'heat';
    this.highlight = null;
  },
  onAdd(map) {
    this.canvas = L.DomUtil.create('canvas', 'heat-canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    this.getPane('heatPane').append(this.canvas);
    map.on('move zoom resize', this.queue, this);
    this.queue();
  },
  onRemove(map) {
    map.off('move zoom resize', this.queue, this);
    cancelAnimationFrame(this.frame);
    this.canvas.remove();
  },
  queue() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.paint());
  },
  paint() {
    const map = this._map;
    if (!map || !map._loaded) return;
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const canvas = this.canvas;
    if (canvas.width !== Math.round(size.x*ratio) || canvas.height !== Math.round(size.y*ratio)) {
      canvas.width = Math.round(size.x*ratio);
      canvas.height = Math.round(size.y*ratio);
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
    }
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    if (this.mode !== 'heat') return;
    const lines = palette.map(() => new Path2D());
    const missing = this.highlight && new Path2D();
    for (const edge of this.strokes) {
      const a = map.latLngToContainerPoint([edge.a[0], edge.a[1]]);
      const b = map.latLngToContainerPoint([edge.b[0], edge.b[1]]);
      if (Math.max(a.x, b.x) < -14 || Math.min(a.x, b.x) > size.x+14 || Math.max(a.y, b.y) < -14 || Math.min(a.y, b.y) > size.y+14) continue;
      const line = missing && edge.key !== this.highlight ? missing : lines[edge.level];
      line.moveTo(a.x, a.y);
      line.lineTo(b.x, b.y);
    }
    ctx.lineCap = ctx.lineJoin = 'round';
    const width = Math.max(1.6, Math.min(3.75, map.getZoom()*.48-4.2));
    if (missing) {
      ctx.globalAlpha = .25;
      ctx.lineWidth = 1.65;
      ctx.strokeStyle = '#a4c7bc';
      ctx.stroke(missing);
    }
    for (let i = 0; i < lines.length; i++) {
      ctx.globalAlpha = .19+i*.012;
      ctx.strokeStyle = palette[i];
      ctx.lineWidth = width + 6;
      ctx.stroke(lines[i]);
    }
    for (let i = 0; i < lines.length; i++) {
      ctx.globalAlpha = .79+i*.029;
      ctx.strokeStyle = palette[i];
      ctx.lineWidth = width + i*.16;
      ctx.stroke(lines[i]);
    }
    ctx.globalAlpha = 1;
  },
});

function span(bounds) {
  return bounds && Math.max(bounds[1][0]-bounds[0][0], bounds[1][1]-bounds[0][1]);
}

export function createAtlas(chooseTrail) {
  const map = L.map('map', {
    zoomControl: false, attributionControl: false, zoomSnap: .25, zoomDelta: .75, minZoom: 3,
    maxZoom: 19, scrollWheelZoom: false, preferCanvas: true, keyboard: true,
    maxBounds: [[-83, -180], [83, 180]], maxBoundsViscosity: .85,
  }).setView([46.215, -74.556], 13);
  const pane = (name, z, interactive = false) => {
    const item = map.createPane(name);
    item.style.zIndex = z;
    if (!interactive) item.style.pointerEvents = 'none';
  };
  pane('terrainPane', 220);
  pane('liftPane', 375);
  pane('trailPane', 395, true);
  pane('heatPane', 415);
  pane('highlightPane', 425);
  pane('labelPane', 520);
  const heat = new HeatLayer().addTo(map);
  const liftLayer = L.layerGroup().addTo(map);
  const trailLayer = L.layerGroup().addTo(map);
  const selection = L.layerGroup().addTo(map);
  const labels = L.layerGroup().addTo(map);
  const liftRenderer = L.canvas({ pane: 'liftPane' });
  const trailRenderer = L.canvas({ pane: 'trailPane', tolerance: 5 });
  const selectionRenderer = L.canvas({ pane: 'highlightPane' });
  const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { className: 'street-tiles', maxZoom: 19, noWrap: true, keepBuffer: 1 });
  const credit = L.control.attribution({ prefix: false }).addTo(map);
  credit.addAttribution('<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>');
  L.control.scale({ position: 'bottomright', imperial: false, maxWidth: 92 }).addTo(map);
  let mode = 'heat';
  let terrain;
  let terrainBounds;
  let area;
  let resortMap;
  let result;
  let picked = '';
  let fitBounds;
  let showStreet = false;
  let allowStreet = false;

  function updateStreet() {
    if (!area) return;
    const needed = allowStreet && (!terrainBounds || !terrainBounds.contains(map.getBounds().pad(-.07)));
    if (needed === showStreet) return;
    showStreet = needed;
    if (needed) street.addTo(map);
    else street.remove();
  }

  function setTerrain() {
    if (terrain) terrain.remove();
    terrain = null;
    terrainBounds = null;
    credit.removeAttribution('Mapzen Terrain Tiles');
    if (resortMap.terrain && area.catalogId) {
      const [w, s, e, n] = resortMap.terrain;
      terrainBounds = L.latLngBounds([s, w], [n, e]);
      terrain = L.imageOverlay(`assets/resorts/${area.catalogId}.webp`, terrainBounds, { className: 'terrain-image', pane: 'terrainPane' }).addTo(map);
      credit.addAttribution('Mapzen Terrain Tiles');
      terrain.once('error', () => {
        terrainBounds = null;
        updateStreet();
      });
    }
  }

  function setBackground() {
    liftLayer.clearLayers();
    trailLayer.clearLayers();
    for (const lift of resortMap.lifts) {
      liftLayer.addLayer(L.polyline(lift.paths, { renderer: liftRenderer, pane: 'liftPane', color: '#dde9e8', weight: 1.5, opacity: mode === 'heat' ? .49 : .66, dashArray: '4 5', interactive: false }));
    }
    for (const trail of resortMap.trails) {
      const path = L.polyline(trail.paths, {
        renderer: trailRenderer, pane: 'trailPane', color: mode === 'heat' ? '#b2ccca' : trailColors[trail.grade],
        weight: mode === 'heat' ? 1.05 : 2.3, opacity: mode === 'heat' ? (picked ? .14 : .35) : (picked && picked !== trail.key ? .32 : .93), interactive: mode === 'trails' && trail.named,
      });
      if (mode === 'trails' && trail.named) {
        const text = document.createElement('span');
        text.textContent = `${trail.name} · ${grades[trail.grade].name}`;
        path.bindTooltip(text, { sticky: true, className: 'atlas-tooltip', direction: 'top', opacity: 1 });
        path.on('click', () => chooseTrail(trail.key, trail.name));
      }
      trailLayer.addLayer(path);
    }
  }

  function mapLabels() {
    labels.clearLayers();
    if (!result || picked || map.getZoom() < 12.5) return;
    const keep = [];
    const window = map.getSize();
    for (const entry of result.ranking.slice(0, 17)) {
      const candidates = resortMap.trails.filter((trail) => trail.key === entry.key).sort((a, b) => b.length-a.length);
      const trail = candidates[0];
      if (!trail) continue;
      const path = [...trail.paths].sort((a, b) => b.length-a.length)[0];
      const loc = path[Math.round((path.length-1)*.54)];
      const p = map.latLngToContainerPoint(loc);
      const text = entry.name.split(',')[0];
      if (p.x < 17 || p.y < 60 || p.x > window.x-100 || p.y > window.y-35 || keep.some((point) => Math.abs(p.x-point.x) < 107 && Math.abs(p.y-point.y) < 27)) continue;
      const label = document.createElement('span');
      label.textContent = text;
      labels.addLayer(L.marker(loc, {
        pane: 'labelPane', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'atlas-label', html: label, iconSize: [100, 15], iconAnchor: [-7, 11] }),
      }));
      keep.push(p);
      if (keep.length >= (window.x < 510 ? 4 : 7)) break;
    }
  }

  function fit() {
    if (fitBounds && span(fitBounds) > .0002) {
      map.fitBounds(fitBounds, { paddingTopLeft: [42, 39], paddingBottomRight: [42, 38], maxZoom: 16, animate: false });
    } else if (area) {
      map.setView(area.center, 14.25, { animate: false });
    }
  }

  function set(resort, data, stats, recenter = true) {
    const changed = !area || area.id !== resort.id || resortMap.terrain !== data.terrain;
    area = resort;
    resortMap = data;
    result = stats;
    heat.strokes = heatStrokes(stats);
    fitBounds = stats.bounds;
    if (!fitBounds && data.trails.length) {
      fitBounds = L.latLngBounds(data.trails.flatMap((trail) => trail.paths).flat()).toBBoxString().split(',').map(Number);
      fitBounds = [[fitBounds[1], fitBounds[0]], [fitBounds[3], fitBounds[2]]];
    }
    if (changed) setTerrain();
    allowStreet = true;
    setBackground();
    if (recenter) fit();
    heat.queue();
    mapLabels();
    updateStreet();
  }

  function highlight(key, move = false) {
    picked = key || '';
    heat.highlight = picked;
    heat.queue();
    selection.clearLayers();
    if (resortMap) setBackground();
    const matches = resortMap?.trails.filter((trail) => trail.key === picked) || [];
    if (matches.length) {
      const lines = matches.flatMap((trail) => trail.paths);
      selection.addLayer(L.polyline(lines, { renderer: selectionRenderer, color: '#e9f9e9', weight: 7.5, opacity: .84, interactive: false }));
      selection.addLayer(L.polyline(lines, { renderer: selectionRenderer, color: mode === 'heat' ? '#f57d42' : trailColors[matches[0].grade], weight: 3.9, opacity: .99, interactive: false }));
      if (move) map.fitBounds(L.latLngBounds(lines.flat()), { padding: [68, 61], maxZoom: 17, animate: false });
    }
    mapLabels();
  }

  map.on('moveend zoomend resize', () => {
    updateStreet();
    mapLabels();
  });
  const frame = document.getElementById('map-frame');
  let smallMap = frame.clientWidth < 520;
  new ResizeObserver(() => {
    map.invalidateSize({ pan: false, debounceMoveend: true });
    const small = frame.clientWidth < 520;
    if (small !== smallMap && !picked && area) fit();
    smallMap = small;
  }).observe(frame);
  document.getElementById('zoom-in').onclick = () => map.zoomIn();
  document.getElementById('zoom-out').onclick = () => map.zoomOut();
  document.getElementById('fit-map').onclick = fit;
  document.getElementById('full-map').onclick = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (frame.requestFullscreen) await frame.requestFullscreen();
  };
  if (!frame.requestFullscreen) document.getElementById('full-map').hidden = true;
  return { set, highlight, setMode(value) {
    mode = value;
    heat.mode = value;
    highlight(picked);
  } };
}
