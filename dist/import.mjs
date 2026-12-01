const utf8 = new TextDecoder();
const MAX_ENTRY = 64 * 1024 * 1024;
const supported = /\.(slopes|zip|gpx|kmz|kml|geojson)$/i;

export function supports(name) {
  return supported.test(name);
}

export function gpsDistance(a, b) {
  const dy = (b[0] - a[0]) * 111195;
  const dx = (b[1] - a[1]) * 111195 * Math.cos((a[0] + b[0]) * Math.PI / 360);
  return Math.hypot(dx, dy);
}

function xml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('XML 文件损坏');
  return doc;
}

function number(value) {
  return value === '' || value == null || !Number.isFinite(Number(value)) ? null : Number(value);
}

function point(lat, lon, elevation, time) {
  lat = number(lat);
  lon = number(lon);
  if (lat == null || lon == null || Math.abs(lat) >= 85 || Math.abs(lon) > 180 || (!lat && !lon)) return null;
  return [lat, lon, number(elevation), number(time)];
}

function timestamp(value) {
  if (!value) return null;
  if (typeof value === 'number') return value > 1e12 ? value / 1000 : value;
  if (typeof value !== 'string') return null;
  value = value.trim();
  // Slopes uses either 12-hour or 24-hour timestamps, depending on the export locale.
  const timed = value.match(/^(\d{4})-(\d\d)-(\d\d)(?:T|\s+)(\d{1,2}):(\d\d):(\d\d)(?:\.(\d+))?\s*(AM|PM)?\s*(?:Z|([+-])(\d\d):?(\d\d))$/i);
  if (timed) {
    const [, y, m, d, h, min, sec, fraction, meridiem, sign, zoneHours, zoneMinutes] = timed;
    const year = Number(y), month = Number(m), day = Number(d), minutes = Number(min), seconds = Number(sec);
    let hours = Number(h);
    if (meridiem) {
      if (hours < 1 || hours > 12) return null;
      hours = hours % 12 + (meridiem.toUpperCase() === 'PM' ? 12 : 0);
    }
    if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59 || seconds > 59) return null;
    if (Number(zoneHours) > 23 || Number(zoneMinutes) > 59) return null;
    const utc = new Date(0);
    utc.setUTCFullYear(year, month-1, day);
    if (utc.getUTCDate() !== day) return null;
    utc.setUTCHours(hours, minutes, seconds, 0);
    const offset = sign ? (sign === '-' ? -1 : 1) * (Number(zoneHours)*60 + Number(zoneMinutes)) : 0;
    return utc.getTime()/1000 - offset*60 + (fraction ? Number(`0.${fraction}`) : 0);
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed / 1000 : null;
}

function localDate(time, offset = 0) {
  return time == null ? '' : new Date((time + offset * 3600) * 1000).toISOString().slice(0, 10);
}

function lowerBound(points, target) {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid][3] < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

async function readZip(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < Math.max(0, bytes.length - 65557)) throw new Error('压缩文件目录损坏');
  const count = view.getUint16(end + 10, true);
  const entries = new Map();
  let offset = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error('压缩文件目录无效');
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const length = view.getUint16(offset + 28, true);
    const local = view.getUint32(offset + 42, true);
    const name = utf8.decode(bytes.subarray(offset + 46, offset + 46 + length));
    offset += 46 + length + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
    entries.set(name, async () => {
      if (flags & 1 || size > MAX_ENTRY) throw new Error('压缩文件过大或受密码保护');
      if (view.getUint32(local, true) !== 0x04034b50) throw new Error('压缩文件条目损坏');
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + compressed > bytes.length) throw new Error('压缩文件条目不完整');
      const data = bytes.subarray(start, start + compressed);
      if (method === 0) return data.slice().buffer;
      if (method !== 8) throw new Error('不支持的压缩方式');
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const output = new Uint8Array(size);
      let written = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (written + value.length > size) throw new Error('解压大小不匹配');
          output.set(value, written);
          written += value.length;
        }
      } finally {
        await reader.cancel();
      }
      if (written !== size) throw new Error('解压大小不匹配');
      return output.buffer;
    });
  }
  return entries;
}

async function slopesActivity(entries, name) {
  const byName = Object.fromEntries([...entries].map(([path, read]) => [path.split('/').at(-1).toLowerCase(), read]));
  const readGps = byName['gps.csv'] || byName['rawgps.csv'];
  if (!byName['metadata.xml'] || !readGps) throw new Error('Slopes 备份缺少轨迹或元数据');
  const [metadata, gps] = await Promise.all([byName['metadata.xml'](), readGps()]);
  const activity = xml(utf8.decode(metadata)).documentElement;
  if (activity.localName !== 'Activity') throw new Error('无法识别 Slopes 备份');
  const attr = (key) => activity.getAttribute(key);
  const gpsText = !gps.byteLength && byName['rawgps.csv'] ? await byName['rawgps.csv']() : gps;
  const points = utf8.decode(gpsText).split(/\r?\n/).map((row) => {
    const [time, lat, lon, elevation] = row.split(',');
    return point(lat, lon, elevation, time);
  }).filter((p) => p && p[3] != null).sort((a, b) => a[3] - b[3]);
  const segments = [];
  const runs = elements(activity, 'Action').filter((action) => action.getAttribute('type')?.toLowerCase() === 'run');
  let timedRuns = 0;
  for (const action of runs) {
    const start = timestamp(action.getAttribute('start'));
    const end = timestamp(action.getAttribute('end'));
    if (start == null || end == null || end <= start) continue;
    timedRuns++;
    const samples = points.slice(lowerBound(points, start - 0.55), lowerBound(points, end + 0.55));
    if (samples.length >= 2) segments.push({ points: samples, downhill: true });
  }
  const center = point(attr('centerLat'), attr('centerLong'))?.slice(0, 2);
  const start = timestamp(attr('start')) ?? points[0]?.[3] ?? null;
  let issue;
  if (!segments.length) {
    if (points.length < 2) issue = '档案缺少足够的 GPS 采样';
    else if (!runs.length) issue = '档案未标记下滑时段';
    else if (!timedRuns) issue = '无法解析下滑时段的时间格式';
    else issue = '下滑时段没有对应的 GPS 采样';
  }
  return {
    id: attr('identifier') || `slopes:${name}:${start}`,
    name,
    resort: attr('locationName')?.trim() || '',
    center,
    date: localDate(start, number(attr('timeZoneOffset')) ?? 0),
    segments,
    issue,
    official: { runs: number(attr('runCount')) ?? segments.length, distance: number(attr('distance')), vertical: number(attr('vertical')) },
  };
}

function child(el, name) {
  return [...(el?.children || [])].find((item) => item.localName === name)?.textContent.trim() || '';
}

function elements(el, name) {
  return Array.from(el.getElementsByTagNameNS('*', name));
}

function addSegment(segments, points, description = '') {
  if (/\b(lift|chairlift|gondola|climb|uphill)\b/i.test(description)) return;
  points = points.filter(Boolean);
  if (points.length >= 2) segments.push({ points, downhill: /\b(downhill|ski run)\b/i.test(description) });
}

function routeXml(text, extension, segments) {
  const doc = xml(text);
  if (extension === 'gpx') {
    for (const line of [...elements(doc, 'trkseg'), ...elements(doc, 'rte')]) {
      const type = line.localName === 'rte' ? 'rtept' : 'trkpt';
      const owner = line.localName === 'rte' ? line : line.parentElement;
      addSegment(segments, elements(line, type).map((el) => point(el.getAttribute('lat'), el.getAttribute('lon'), child(el, 'ele'), timestamp(child(el, 'time')))), `${child(owner, 'type')} ${child(owner, 'name')}`);
    }
    const meta = elements(doc, 'metadata')[0];
    return { resort: child(meta, 'resort'), date: child(meta, 'time').slice(0, 10) };
  }
  for (const track of elements(doc, 'Track')) {
    const times = elements(track, 'when').map((t) => timestamp(t.textContent.trim()));
    const owner = track.closest('Placemark');
    addSegment(segments, elements(track, 'coord').map((el, i) => {
      const [lon, lat, ele] = el.textContent.trim().split(/\s+/);
      return point(lat, lon, ele, times[i]);
    }), child(owner, 'name'));
  }
  for (const line of elements(doc, 'LineString')) {
    const owner = line.closest('Placemark');
    if (owner && elements(owner, 'Track').length) continue;
    addSegment(segments, child(line, 'coordinates').split(/\s+/).map((value) => {
      const [lon, lat, ele] = value.split(',');
      return point(lat, lon, ele);
    }), child(owner, 'name'));
  }
  return {};
}

function geojsonRoutes(data, segments, properties = {}) {
  if (!data) return;
  if (data.type === 'FeatureCollection') data.features.forEach((feature) => geojsonRoutes(feature, segments));
  if (data.type === 'Feature') geojsonRoutes(data.geometry, segments, data.properties || {});
  if (data.type === 'GeometryCollection') data.geometries.forEach((geometry) => geojsonRoutes(geometry, segments, properties));
  const lines = data.type === 'LineString' ? [data.coordinates] : data.type === 'MultiLineString' ? data.coordinates : [];
  for (const line of lines) addSegment(segments, line.map(([lon, lat, ele, time], i) => point(lat, lon, ele, timestamp(properties.times?.[i] || time) ?? number(time))), `${properties.type || ''} ${properties.name || ''}`);
}

function signature(segments) {
  let hash = 2166136261;
  for (const { points } of segments) {
    for (const p of points) {
      hash = Math.imul(hash ^ Math.round(p[0] * 1e5), 16777619);
      hash = Math.imul(hash ^ Math.round(p[1] * 1e5), 16777619);
      hash = Math.imul(hash ^ Math.round(p[3] || 0), 16777619);
    }
  }
  return `gps:${hash >>> 0}`;
}

async function parseFile(buffer, name, depth = 0) {
  const extension = name.split('.').at(-1).toLowerCase();
  if (extension === 'slopes') return [await slopesActivity(await readZip(buffer), name)];
  if (extension === 'zip' || extension === 'kmz') {
    if (depth >= 3) throw new Error('压缩文件嵌套层数过多');
    const activities = [];
    const entries = await readZip(buffer);
    const names = [...entries.keys()].filter(supports);
    if (extension === 'kmz' && names.some((file) => /(^|\/)doc\.kml$/i.test(file))) {
      const file = names.find((item) => /(^|\/)doc\.kml$/i.test(item));
      return parseFile(await entries.get(file)(), file, depth + 1);
    }
    for (const file of names) activities.push(...await parseFile(await entries.get(file)(), file, depth + 1));
    return activities;
  }
  if (!supports(name)) return [];
  const text = utf8.decode(buffer);
  const segments = [];
  let info = {};
  if (extension === 'geojson') {
    const data = JSON.parse(text);
    geojsonRoutes(data, segments);
    info = { resort: data.properties?.resort, date: String(data.properties?.date || '').slice(0, 10) };
  } else {
    info = routeXml(text, extension, segments);
  }
  if (!segments.length) return [];
  const firstTimed = segments.flatMap((segment) => segment.points.slice(0, 1)).find((p) => p[3] != null);
  return [{ id: signature(segments), name, resort: typeof info.resort === 'string' ? info.resort : '', date: info.date || localDate(firstTimed?.[3]), segments }];
}

export async function importActivities(files, progress) {
  const candidates = files.filter((file) => supports(file.name));
  const activities = new Map();
  const errors = [];
  let visited = 0;
  const queue = candidates.entries();
  const readNext = async () => {
    for (const [index, file] of queue) {
      try {
        const results = await parseFile(await file.arrayBuffer(), file.name);
        if (!results.length) errors.push({ name: file.name, message: '没有可用的滑行轨迹' });
        for (const activity of results) {
          if (!activity.segments.length) errors.push({ name: file.name, message: activity.issue || '没有可用的下滑 GPS' });
          const current = activities.get(activity.id);
          if (!current || current.activity.segments.length < activity.segments.length) activities.set(activity.id, { index, activity });
        }
      } catch (error) {
        errors.push({ name: file.name, message: error.message });
      }
      progress?.(++visited, candidates.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, candidates.length) }, readNext));
  return { activities: [...activities.values()].sort((a, b) => a.index - b.index).map(({ activity }) => activity), count: candidates.length, errors };
}
