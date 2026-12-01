import { gpsDistance } from './import.mjs';
import { estimateSlopes, hasSlopeGrade, mostRecordedGrade, slopeBins, slopeHistogram } from './slope.mjs';
import { explorationCatalog, explorationProgress } from './exploration.mjs';

export const grades = {
  green: { name: '绿道', color: '#2a986f', symbol: 'circle' },
  blue: { name: '蓝道', color: '#397ec3', symbol: 'square' },
  red: { name: '红道', color: '#da554c', symbol: 'square' },
  black: { name: '黑道', color: '#304048', symbol: 'diamond' },
  double: { name: '双黑道', color: '#694d7e', symbol: 'double' },
  other: { name: '其他难度', color: '#c18c40', symbol: 'circle' },
  unknown: { name: '未识别', color: '#a3aeb1', symbol: 'ring' },
};

function grade(value, convention) {
  if (!value) return 'unknown';
  if (convention === 'europe') {
    return { novice: 'green', easy: 'blue', intermediate: 'red', advanced: 'black', expert: 'black', extreme: 'black' }[value] || 'other';
  }
  if (convention === 'japan') {
    return { novice: 'green', easy: 'green', intermediate: 'red', advanced: 'black', expert: 'black', extreme: 'black' }[value] || 'other';
  }
  return { novice: 'green', easy: 'green', intermediate: 'blue', advanced: 'black', expert: 'double', extreme: 'double' }[value] || 'other';
}

const normalized = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function trailMap(raw) {
  return {
    terrain: raw.terrain,
    lifts: raw.lifts.map(([, name, , , paths]) => ({ name, paths })),
    trails: raw.trails.map(([id, name, difficulty, convention, paths, heights, ref, areaIds]) => ({
      id, key: name ? normalized(name) : `unnamed:${id}`, name: name || (ref ? `雪道 ${ref}` : '未命名雪道'),
      catalogKey: name ? normalized(name) || id : ref ? `ref:${normalized(String(ref)) || ref}` : id,
      named: Boolean(name || ref), grade: grade(difficulty, convention), paths, heights, areaIds,
      length: paths.reduce((sum, path) => sum + path.slice(1).reduce((d, p, i) => d + gpsDistance(path[i], p), 0), 0),
    })),
  };
}

function lookupShape(body) {
  const result = { trails: [], lifts: [] };
  for (const { properties: p, geometry: g } of body.features || []) {
    if (!g || ['abandoned', 'disused', 'planned'].includes(p.status)) continue;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    if (!lines.length || (p.type === 'run' && !p.uses?.includes('downhill'))) continue;
    const paths = lines.filter((line) => line.length >= 2).map((line) => line.map(([lon, lat]) => [lat, lon]));
    const areaIds = (p.skiAreas || []).map((area) => typeof area === 'string' ? area : area?.properties?.id || area?.id).filter(Boolean);
    result[p.type === 'run' ? 'trails' : 'lifts'].push([p.id, p.name, p.difficulty, p.difficultyConvention, paths, p.elevationProfile?.heights, p.ref, areaIds]);
  }
  return result;
}

const resortMaps = new Map();

export function loadResortMap(resort) {
  if (resortMaps.has(resort.id)) return resortMaps.get(resort.id);
  const promise = (async () => {
    if (resort.catalogId) {
      const response = await fetch(`assets/resorts/${resort.catalogId}.json`);
      if (response.ok && response.headers.get('content-type')?.includes('json')) return trailMap(await response.json());
    }
    const [lat, lon] = resort.center;
    const radius = Math.min(resort.radius || 4500, 12000);
    const dy = radius / 111195;
    const dx = dy / Math.cos(lat * Math.PI / 180);
    const box = [Math.max(-180, lon-dx), lat-dy, Math.min(180, lon+dx), lat+dy].map((v) => v.toFixed(3)).join(',');
    const response = await fetch(`https://api.openskimap.org/features.geojson?bbox=${box}&types=run,lift`, { signal: AbortSignal.timeout(14000) });
    if (!response.ok) throw new Error('雪道地图暂时无法加载');
    return trailMap(lookupShape(await response.json()));
  })();
  resortMaps.set(resort.id, promise);
  promise.catch(() => resortMaps.delete(resort.id));
  return promise;
}

export async function loadCatalog() {
  return Promise.all(['assets/ski-areas.json', 'assets/resort-aliases.json'].map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('雪场目录无法加载');
    return response.json();
  }));
}

export function activitiesByResort(activities, [catalog, aliases]) {
  const resortGroups = new Map();
  const publicNames = new Map();
  for (const row of catalog) {
    const key = normalized(row[1]);
    if (!publicNames.has(key)) publicNames.set(key, []);
    publicNames.get(key).push(row);
  }
  for (const activity of activities) {
    if (!activity.segments.length) continue;
    const hasName = Boolean(activity.resort);
    const points = activity.segments.flatMap(({ points: p }) => [p[0], p[Math.floor(p.length / 2)], p.at(-1)]);
    const center = activity.center || [0, 1].map((dim) => points.reduce((sum, p) => sum + p[dim], 0) / points.length);
    let match = hasName ? aliases[activity.resort] : null;
    if (!match) {
      let nearest = Infinity;
      const named = hasName && publicNames.get(normalized(activity.resort));
      for (const area of named || catalog) {
        const dist = gpsDistance(center, [area[2], area[3]]);
        if (dist < nearest && dist <= Math.max(3400, area[7] + 1200)) {
          match = area;
          nearest = dist;
        }
      }
    }
    const id = activity.resort === 'Tres Valles' ? 'tres-valles' : match?.[0] || (hasName ? normalized(activity.resort) : `GPS ${center[0].toFixed(1)}, ${center[1].toFixed(1)}`);
    if (!resortGroups.has(id)) {
      const [catalogId, name, lat, lon, country, region, convention, radius] = match || [];
      const areas = id === 'tres-valles'
        ? Object.fromEntries(['El Colorado', 'La Parva', 'Valle Nevado'].filter((area) => aliases[area]).map((area) => [aliases[area][0], area]))
        : catalogId ? { [catalogId]: '' } : {};
      resortGroups.set(id, {
        id, catalogId, name: activity.resort || name || id, center: match ? [lat, lon] : center,
        country, region, convention, radius, areas, activities: [],
      });
    }
    resortGroups.get(id).activities.push(activity);
  }
  return [...resortGroups.values()].sort((a, b) => b.activities.length - a.activities.length || a.name.localeCompare(b.name));
}

const CELL = 72;

function grid(center, map) {
  const factor = 111195 * Math.cos(center[0] * Math.PI / 180);
  const toXY = (p) => [(p[1] - center[1]) * factor, (p[0] - center[0]) * 111195];
  const cells = new Map();
  const populate = (feature, lift) => {
    for (const path of feature.paths) {
      const coords = path.map(toXY);
      for (let i = 1; i < coords.length; i++) {
        const [x, y] = coords[i-1];
        const [endX, endY] = coords[i];
        const dx = endX-x;
        const dy = endY-y;
        const length = Math.hypot(dx, dy);
        if (!length) continue;
        const edge = { x, y, dx, dy, length, feature, lift };
        for (let gx = Math.floor((Math.min(x, endX)-47) / CELL); gx <= Math.floor((Math.max(x, endX)+47) / CELL); gx++) {
          for (let gy = Math.floor((Math.min(y, endY)-47) / CELL); gy <= Math.floor((Math.max(y, endY)+47) / CELL); gy++) {
            const key = `${gx},${gy}`;
            if (!cells.has(key)) cells.set(key, []);
            cells.get(key).push(edge);
          }
        }
      }
    }
  };
  map.trails.forEach((trail) => populate(trail, false));
  map.lifts.forEach((lift) => populate(lift, true));
  return { toXY, cells };
}

function nearest(index, a, b, previous) {
  const x = (a[0] + b[0]) / 2;
  const y = (a[1] + b[1]) / 2;
  const aDx = b[0] - a[0];
  const aDy = b[1] - a[1];
  const aLength = Math.hypot(aDx, aDy);
  const choices = new Map();
  let lift = Infinity;
  for (const edge of index.cells.get(`${Math.floor(x/CELL)},${Math.floor(y/CELL)}`) || []) {
    const t = Math.max(0, Math.min(1, ((x-edge.x)*edge.dx + (y-edge.y)*edge.dy) / (edge.length**2)));
    const dist = Math.hypot(x-edge.x-t*edge.dx, y-edge.y-t*edge.dy);
    if (dist > 42) continue;
    const alignment = Math.abs(aDx*edge.dx + aDy*edge.dy) / (aLength * edge.length);
    if (dist > 16 && alignment < .48) continue;
    const score = dist + (1-alignment)*18;
    if (edge.lift) {
      lift = Math.min(score, lift);
      continue;
    }
    const feature = edge.feature;
    const key = `${feature.key}:${feature.grade}`;
    const adjusted = score - (previous === feature.key ? 5 : 0);
    if (adjusted > 43 || adjusted >= (choices.get(key)?.score ?? Infinity)) continue;
    choices.set(key, { score: adjusted, feature });
  }
  let best;
  let second;
  for (const value of choices.values()) {
    if (!best || value.score < best.score) {
      second = best;
      best = value;
    } else if (!second || value.score < second.score) {
      second = value;
    }
  }
  const ambiguous = second && second.score - best.score < 3.0 && best.score > 11 && best.feature.key !== previous;
  return { trail: best && !ambiguous ? best.feature : null, lift, score: best?.score ?? Infinity };
}

function cleaned(points) {
  const lines = [];
  let line = [];
  for (const p of points) {
    const prev = line.at(-1);
    if (!prev) {
      line.push(p);
      continue;
    }
    const distance = gpsDistance(prev, p);
    if (distance > 280 || (prev[3] != null && p[3] != null && p[3] - prev[3] > 95 && distance > 45)) {
      if (line.length > 1) lines.push(line);
      line = [p];
    } else if (distance >= 8) {
      const splits = Math.ceil(distance / 27);
      for (let i = 1; i <= splits; i++) line.push(p.map((value, j) => value == null || prev[j] == null ? value : prev[j]+(value-prev[j])*i/splits));
    }
  }
  if (line.length > 1) lines.push(line);
  return lines;
}

function minimumVisitDistance(mappedLength) {
  return Math.min(68, Math.max(27, mappedLength*.25));
}

export function summarize(activities, center, map, convention, areas = {}) {
  const index = grid(center, map);
  const catalog = explorationCatalog(map.trails, areas);
  const explored = new Set();
  const byGrade = Object.fromEntries(Object.keys(grades).map((id) => [id, 0]));
  const byName = new Map();
  const slopeReference = new Map();
  const unknownSlope = slopeHistogram();
  const withoutSlope = {};
  const heatCells = new Map();
  const passes = [];
  let mapped = 0;
  let matchedDistance = 0;
  let gpsLength = 0;
  let totalDist = 0;
  let totalVertical = 0;
  let noRunGrade = 0;
  let runs = 0;
  const days = new Set();
  const bounds = [[Infinity, Infinity], [-Infinity, -Infinity]];
  for (const activity of activities) {
    days.add(activity.date || activity.id);
    let activityDistance = 0;
    let activityVertical = 0;
    let activityRuns = 0;
    for (const segment of activity.segments) {
      const visits = new Map();
      const catalogVisits = new Map();
      const cells = new Set();
      const runGrades = {};
      let accepted = false;
      let simpleRunLength = 0;
      let missingSlope = 0;
      for (const points of cleaned(segment.points)) {
        const projected = points.map(index.toXY);
        const slopes = slopeBins(points);
        let previous = '';
        let group = [];
        let groupKey = null;
        const close = () => {
          if (group.length > 1) passes.push({ points: group, key: groupKey });
          group = [];
        };
        for (let i = 1; i < points.length; i++) {
          const a = points[i-1];
          const b = points[i];
          const cadenceA = points[Math.max(0, i-4)];
          const cadenceB = points[Math.min(points.length-1, i+3)];
          const climbing = cadenceA[2] != null && cadenceB[2] != null && cadenceB[2]-cadenceA[2] > Math.max(8, .07*gpsDistance(cadenceA, cadenceB));
          const match = nearest(index, projected[i-1], projected[i], previous);
          if (!segment.downhill && (climbing || match.lift + 10 < match.score || (cadenceA[2] == null && !match.trail))) {
            close();
            previous = '';
            continue;
          }
          const length = gpsDistance(a, b);
          if (!length) continue;
          accepted = true;
          simpleRunLength += length;
          const trail = match.trail;
          previous = trail?.key || '';
          const key = trail?.key || null;
          if (!group.length || groupKey !== key) {
            close();
            groupKey = key;
            group = [a];
          }
          group.push(b);
          const [x, y] = projected[i];
          for (const [dx, dy] of [[0, 0], [-8, 0], [8, 0], [0, -8], [0, 8]]) cells.add(`${Math.floor((x+dx)/28)},${Math.floor((y+dy)/28)}`);
          for (const p of [a, b]) {
            for (let axis = 0; axis < 2; axis++) {
              bounds[0][axis] = Math.min(bounds[0][axis], p[axis]);
              bounds[1][axis] = Math.max(bounds[1][axis], p[axis]);
            }
          }
          if (trail) {
            mapped += length;
            if (trail.grade !== 'unknown') matchedDistance += length;
            if (trail.named) {
              if (!visits.has(key)) visits.set(key, { name: trail.name, length: 0, scale: trail.length, grades: {} });
              const visit = visits.get(key);
              visit.length += length;
              visit.grades[trail.grade] = (visit.grades[trail.grade] || 0) + length;
              const route = catalog.byPart.get(trail.id);
              if (route && !explored.has(route.key)) catalogVisits.set(route, (catalogVisits.get(route) || 0) + length);
            }
          }
          const grade = trail?.grade || 'unknown';
          byGrade[grade] += length;
          const slope = slopes[i];
          if (grade === 'unknown') {
            if (slope >= 0) unknownSlope[slope] += length;
            else missingSlope += length;
          } else if (hasSlopeGrade(grade)) {
            runGrades[grade] = (runGrades[grade] || 0) + length;
            if (slope >= 0 && trail.named) {
              const gradeKey = `${trail.key}:${grade}`;
              if (!slopeReference.has(gradeKey)) slopeReference.set(gradeKey, { grade, bins: slopeHistogram() });
              slopeReference.get(gradeKey).bins[slope] += length;
            }
          }
          if (a[2] != null && b[2] != null) activityVertical += Math.max(0, a[2]-b[2]);
        }
        close();
      }
      if (!accepted) continue;
      if (missingSlope) {
        const grade = mostRecordedGrade(runGrades);
        if (grade) withoutSlope[grade] = (withoutSlope[grade] || 0) + missingSlope;
        else noRunGrade += missingSlope;
      }
      activityDistance += simpleRunLength;
      if (simpleRunLength >= 45) activityRuns++;
      for (const key of cells) heatCells.set(key, (heatCells.get(key) || 0) + 1);
      for (const [route, length] of catalogVisits) {
        if (length >= Math.min(minimumVisitDistance(route.length), route.length*.65)) explored.add(route.key);
      }
      for (const [key, visit] of visits) {
        if (visit.length < minimumVisitDistance(visit.scale)) continue;
        if (!byName.has(key)) byName.set(key, { key, name: visit.name, count: 0, distance: 0, grades: {} });
        const trail = byName.get(key);
        trail.count++;
        trail.distance += visit.length;
        for (const [gradeId, meters] of Object.entries(visit.grades)) trail.grades[gradeId] = (trail.grades[gradeId] || 0) + meters;
      }
    }
    gpsLength += activityDistance;
    totalDist += activity.official?.distance ?? activityDistance;
    totalVertical += activity.official?.vertical ?? activityVertical;
    runs += activity.official?.runs ?? activityRuns;
  }
  const ranking = [...byName.values()].map((trail) => ({ ...trail, grade: Object.entries(trail.grades).sort((a, b) => b[1]-a[1])[0][0] }))
    .sort((a, b) => b.count-a.count || b.distance-a.distance || a.name.localeCompare(b.name));
  const slopeEstimate = estimateSlopes(slopeReference, unknownSlope, { convention, matched: byGrade, withoutSlope, noRunGrade });
  const exploration = explorationProgress(catalog, explored);
  return { byGrade, slopeEstimate, exploration, ranking, days: days.size, runs, totalDist, totalVertical, gpsLength, mapped, matchedDistance, passes, heatCells, bounds: Number.isFinite(bounds[0][0]) ? bounds : null, project: index.toXY };
}

export function demoActivities(map) {
  const chosen = Object.keys(grades).flatMap((key) => map.trails.filter((trail) => trail.grade === key && trail.named && trail.length > 330 && trail.length < 4400).sort((a, b) => b.length-a.length).slice(0, key === 'green' || key === 'blue' ? 5 : 2));
  return Array.from({ length: 9 }, (_, day) => ({
    id: `demo:${day}`, date: `2026-02-${String(day * 2 + 2).padStart(2, '0')}`, resort: 'Mont Tremblant Ski Resort',
    segments: chosen.filter((trail, i) => (day+i)%3 || i < 2).flatMap((trail, i) => trail.paths.map((path) => ({
      downhill: true,
      points: path.map(([lat, lon], p) => [lat+Math.sin(p*.68+i+day)*.000029, lon+Math.cos(p*.55-i+day)*.000032, trail.heights?.[Math.min(trail.heights.length-1, Math.round(p / Math.max(1, path.length-1) * (trail.heights.length-1)))] ?? null, null]),
    }))),
  }));
}
