import { importActivities } from './import.mjs?v=slopes-time-2';
import { activitiesByResort, demoActivities, grades, loadCatalog, loadResortMap, summarize } from './analysis.mjs';
import { achievementBadges } from './exploration.mjs';
import { createAtlas } from './map.mjs';

const $ = (id) => document.getElementById(id);
const num = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 0 });
const km = new Intl.NumberFormat('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const country = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
const emptyMap = { trails: [], lifts: [] };
const catalogPromise = loadCatalog();
const browserLocal = ['127.0.0.1', 'localhost'].includes(location.hostname);
const localHeaders = { 'X-Slope-Atlas': 'read-data' };
const report = { activities: [], count: 0, errors: [] };
const state = { resorts: [], local: false, demo: false, importing: false, request: 0, picked: '', mode: 'heat', expanded: false, stats: null };
const datasets = new Map();
const atlas = createAtlas(selectTrail);
let toastTimer;

function dom(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value != null) element.textContent = value;
  return element;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function gradeSymbol(id, color) {
  const grade = grades[id];
  const symbol = dom('i', `grade-symbol ${grade.symbol}`);
  symbol.style.setProperty('--grade', color || grade.color);
  symbol.setAttribute('aria-hidden', 'true');
  return symbol;
}

function season(activity, resort) {
  if (!/^\d{4}-\d{2}/.test(activity.date)) return '';
  const year = Number(activity.date.slice(0, 4));
  const month = Number(activity.date.slice(5, 7));
  if (resort.center[0] < 0) return String(year);
  const first = month < 7 ? year-1 : year;
  return `${first}/${String(first+1).slice(-2)}`;
}

function updateSeasons() {
  const resort = state.resorts.find((item) => item.id === $('resort-select').value);
  const previous = $('season-select').value;
  const options = [new Option('全部雪季', 'all')];
  if (resort) {
    const values = [...new Set(resort.activities.map((activity) => season(activity, resort)).filter(Boolean))].sort().reverse();
    options.push(...values.map((value) => new Option(`${value} 雪季`, value)));
  }
  $('season-select').replaceChildren(...options);
  $('season-select').disabled = options.length < 2;
  if (options.some((option) => option.value === previous)) $('season-select').value = previous;
}

function updateSource() {
  const valid = report.activities.filter((activity) => activity.segments.length).length;
  $('source-badge').dataset.demo = String(state.demo || !report.count);
  $('source-text').textContent = state.demo ? '示例数据' : report.count ? `已读取 ${num.format(report.count)} 个档案` : '尚未导入记录';
  $('page-description').textContent = state.demo ? '正在查看 Mont Tremblant 示例。导入 Slopes 档案后可查看自己的记录。' : valid ? `已读取 ${num.format(valid)} 条含下滑 GPS 的记录，覆盖 ${state.resorts.length} 个雪场。` : '导入 Slopes 记录，查看各雪场的轨迹和常滑雪道。';
}

function populateResorts(resorts) {
  const previous = $('resort-select').value;
  state.resorts = resorts;
  $('resort-select').replaceChildren(...(resorts.length ? resorts.map((area) => new Option(area.name, area.id)) : [new Option('请先导入滑雪记录', '')]));
  $('resort-select').disabled = !resorts.length;
  if (resorts.some((area) => area.id === previous)) $('resort-select').value = previous;
  updateSeasons();
  updateSource();
}

function setMetric(key, value) {
  $(`stat-${key}`).textContent = value;
}

function roundPercents(list) {
  const values = list.map((value) => Math.floor(value * 100));
  const order = list.map((value, i) => [i, value * 100-values[i]]).sort((a, b) => b[1]-a[1]);
  const left = 100-values.reduce((sum, value) => sum+value, 0);
  for (const [index] of order.slice(0, left)) values[index]++;
  return values;
}

function renderDifficulty(stats, source) {
  const distance = stats?.gpsLength || 0;
  const toggle = $('slope-estimate');
  toggle.disabled = !distance;
  const showEstimate = toggle.checked && Boolean(distance);
  const estimated = showEstimate ? stats.slopeEstimate : null;
  const adjusted = Object.fromEntries(Object.keys(grades).map((key) => {
    const measured = stats?.byGrade[key] || 0;
    const value = key === 'unknown' && showEstimate ? 0 : measured + (estimated?.byGrade[key] || 0);
    return [key, value];
  }));
  const normalized = Object.keys(grades).filter((key) => adjusted[key] > 0 || ['green', 'blue', 'black'].includes(key) || (!showEstimate && key === 'unknown'));
  const ratios = normalized.map((key) => distance ? adjusted[key]/distance : 0);
  const percents = distance ? roundPercents(ratios) : ratios;
  let angle = 0;
  const stops = [];
  const arc = (color, ratio) => {
    if (!ratio) return;
    const next = Math.min(360, angle+ratio*360);
    stops.push(`${color} ${angle.toFixed(3)}deg ${next.toFixed(3)}deg`);
    angle = next;
  };
  const items = normalized.map((key, i) => {
    const entry = grades[key];
    const extra = estimated?.byGrade[key] || 0;
    const estimateRatio = extra ? extra/distance : 0;
    arc(entry.color, Math.max(0, ratios[i]-estimateRatio));
    arc(`color-mix(in srgb, ${entry.color}, white 46%)`, estimateRatio);
    const row = dom('div', 'grade-row');
    const label = dom('div', 'grade-label');
    label.append(dom('span', '', entry.name));
    if (estimateRatio) {
      const percent = estimateRatio*100;
      label.append(dom('span', 'estimated-grade', `含估算 ${percent >= .1 ? `${percent.toFixed(1)}%` : '<0.1%'}`));
    }
    row.append(gradeSymbol(key), label, dom('strong', '', distance ? `${percents[i]}%` : '—'));
    if (distance) row.title = `${km.format(adjusted[key]/1000)} 公里${extra ? `，其中 ${km.format(extra/1000)} 公里为估算` : ''}`;
    return row;
  });
  $('grade-list').replaceChildren(...items);
  $('donut').style.background = stops.length ? `conic-gradient(${stops.join(',')})` : '';
  $('coverage').textContent = distance ? `${Math.round(stats.matchedDistance/distance*100)}%` : '—';
  let note = distance ? `地图匹配 ${km.format(stats.matchedDistance/1000)} / ${km.format(distance/1000)} 公里。` : '导入含 GPS 的记录后显示难度占比。';
  const breakdown = [];
  if (estimated?.distance) {
    note = `地图匹配 ${km.format(stats.matchedDistance/1000)} 公里 · 估算补齐 ${km.format(estimated.distance/1000)} 公里`;
    if (estimated.bandDistance) breakdown.push(`按预设坡度区间分档 ${km.format(estimated.bandDistance/1000)} 公里`);
    if (estimated.noSlopeDistance) breakdown.push(`缺少可用坡度 ${km.format(estimated.noSlopeDistance/1000)} 公里`);
    if (estimated.defaultDistance) breakdown.push(`缺少可对照记录，按黑道估算 ${km.format(estimated.defaultDistance/1000)} 公里`);
  }
  $('coverage-note').textContent = [source, note].filter(Boolean).join(' ');
  $('coverage-note').title = breakdown.join(' · ');
}

function renderRanking() {
  const results = state.stats?.ranking || [];
  const shown = state.expanded ? results : results.slice(0, 5);
  $('rank-list').replaceChildren(...shown.map(({ key, name, count, grade }, i) => {
    const li = dom('li');
    const row = dom('button', 'rank-row');
    row.type = 'button';
    row.dataset.trail = key;
    row.setAttribute('aria-pressed', String(key === state.picked));
    row.title = `在地图上查看 ${name}`;
    const label = dom('span', 'rank-name');
    const difficulty = dom('span', 'rank-grade');
    difficulty.append(gradeSymbol(grade), dom('span', '', grades[grade].name));
    label.append(dom('strong', '', name), difficulty);
    const value = dom('span', 'rank-count', num.format(count));
    value.append(dom('small', '', '次'));
    row.append(dom('span', 'rank-index', i+1), label, value);
    row.addEventListener('click', () => selectTrail(key, name, true));
    li.append(row);
    return li;
  }));
  $('rank-empty').hidden = Boolean(results.length);
  $('rank-empty').textContent = state.stats?.gpsLength ? '这一范围内暂无可识别的命名雪道。' : '这里会显示你滑得最多的雪道。';
  const more = $('more-trails');
  more.hidden = results.length <= 5;
  more.firstChild.textContent = state.expanded ? '收起雪道 ' : `显示全部 ${results.length} 条雪道 `;
  more.setAttribute('aria-expanded', String(state.expanded));
  more.querySelector('.icon').style.transform = state.expanded ? 'rotate(180deg)' : '';
}

function progressPercent(visited, total) {
  return visited === total ? '100%' : `${Math.min(999, Math.round(1000*visited/total))/10}%`;
}

function explorationRow(grade, group) {
  const details = dom('details', 'explore-row');
  details.dataset.grade = grade;
  const summary = dom('summary', 'explore-row-head');
  const line = dom('span', 'explore-row-line');
  const label = dom('span', 'explore-grade');
  const text = grade === 'unknown' ? '未标注难度' : grades[grade].name;
  label.append(gradeSymbol(grade), dom('strong', '', text));
  const counts = dom('span', 'explore-row-counts');
  counts.append(dom('span', 'explore-fraction', `${num.format(group.visited)} / ${num.format(group.total)} 条`),
    dom('strong', 'explore-row-percent', progressPercent(group.visited, group.total)), icon('chevron'));
  line.append(label, counts);
  const track = dom('span', 'explore-track');
  track.setAttribute('aria-hidden', 'true');
  const bar = dom('span', 'explore-fill');
  bar.style.background = grades[grade].color;
  bar.style.width = `${100*group.visited/group.total}%`;
  track.append(bar);
  summary.append(line, track);
  const trails = dom('ul', 'explore-trails');
  trails.setAttribute('aria-label', `${text}清单`);
  details.append(summary, trails);
  details.addEventListener('toggle', () => {
    if (!details.open || trails.childElementCount) return;
    trails.replaceChildren(...group.trails.map(({ name, area, seen }) => {
      const row = dom('li', 'explore-trail');
      const title = dom('span', 'explore-trail-name', name);
      if (area) title.append(dom('small', '', area));
      const status = dom('span', seen ? 'explore-seen' : 'explore-unseen', seen ? '已滑过' : '待探索');
      if (seen) status.prepend(icon('check'));
      row.append(title, status);
      return row;
    }));
  });
  return details;
}

function renderExploration(stats, resort, selected) {
  const progress = stats?.exploration;
  const total = progress?.total || 0;
  $('explore-scope').textContent = resort ? `${resort.name} · ${selected === 'all' ? '全部雪季' : `${selected} 雪季`}` : '按雪场和雪季统计';
  $('explore-total').hidden = !total;
  $('explore-empty').hidden = Boolean(total);
  $('explore-empty').textContent = resort ? '公开地图暂缺可归属于这个雪场的雪道目录。' : '导入滑雪记录后查看各难度的雪道进度。';
  $('explore-grades').replaceChildren(...(total ? Object.keys(grades).filter((grade) => progress.byGrade[grade]).map((grade) => explorationRow(grade, progress.byGrade[grade])) : []));
  if (total) {
    $('explore-percent').textContent = progressPercent(progress.visited, total);
    $('explore-count').textContent = `已滑 ${num.format(progress.visited)} / ${num.format(total)} 条`;
  }

  const badges = achievementBadges(stats);
  $('badge-count').textContent = `${badges.filter((badge) => badge.unlocked).length} / ${badges.filter((badge) => badge.target > 0).length} 已解锁`;
  $('badge-grid').replaceChildren(...badges.map(({ id, name, icon: symbol, tone, goal, value, unit, target, unlocked }) => {
    const card = dom('li', 'badge-tile');
    card.dataset.badge = id;
    card.dataset.tone = tone;
    card.dataset.earned = String(unlocked);
    const medal = dom('span', 'badge-medal');
    medal.append(icon(symbol));
    const description = dom('span', 'badge-goal', goal);
    const available = target > 0;
    const status = dom('span', 'badge-status', unlocked ? '已解锁' : available ? `${num.format(Math.floor(value))} / ${num.format(target)} ${unit}` : '暂无可计入雪道');
    if (unlocked) status.prepend(icon('check'));
    card.append(medal, dom('strong', 'badge-name', name), description, status);
    return card;
  }));
}

function selectTrail(key, name, move = false) {
  state.picked = key && key !== state.picked ? key : '';
  $('map-selection').hidden = !state.picked;
  $('map-selection').firstElementChild.textContent = state.picked ? name : '';
  for (const row of $('rank-list').querySelectorAll('button')) row.setAttribute('aria-pressed', String(row.dataset.trail === state.picked));
  atlas.highlight(state.picked, Boolean(state.picked && move));
  if (state.picked && move && window.matchMedia('(max-width: 850px)').matches) $('map-card').scrollIntoView({ block: 'start' });
}

function renderLegend(map = state.map) {
  const legend = $('map-legend');
  const marker = dom('span');
  $('map-indicator').replaceChildren(marker, state.mode === 'heat' ? '滑行密度' : '公开雪道');
  if (state.mode === 'heat') {
    const labels = dom('div');
    labels.append(dom('span', '', '较少'), dom('span', '', '频繁'));
    legend.replaceChildren(labels, dom('div', 'heat-ramp'));
    legend.style.width = '';
    $('map-foot-text').textContent = '颜色越暖，同一区域经过的次数越多。';
  } else {
    const labels = dom('div', 'trail-legend');
    const colors = { green: '#7ada9b', blue: '#7cc9f6', red: '#fa9183', black: '#e3e8e8', double: '#d9b4ef', other: '#efc67a', unknown: '#a3b7b6' };
    for (const key of Object.keys(grades).filter((id) => map?.trails.some((trail) => trail.grade === id))) {
      const label = dom('span');
      label.append(gradeSymbol(key, colors[key]), grades[key].name);
      labels.append(label);
    }
    if (!labels.childElementCount) labels.textContent = '暂无公开雪道';
    legend.replaceChildren(labels);
    legend.style.width = 'min(275px, calc(100% - 60px))';
    $('map-foot-text').textContent = '实线为雪道，虚线为缆车。点击雪道查看名称和难度。';
  }
}

async function draw(recenter = true) {
  const token = ++state.request;
  state.expanded = false;
  selectTrail('', '');
  const resort = state.resorts.find((area) => area.id === $('resort-select').value);
  if (!resort) {
    ['days', 'runs', 'distance', 'vertical'].forEach((key) => setMetric(key, '—'));
    $('map-message').hidden = false;
    $('map-message').textContent = '导入 Slopes 记录后查看雪场地图';
    $('map-location').textContent = '等待导入';
    renderDifficulty(null);
    renderRanking();
    renderExploration(null);
    return;
  }
  const selected = $('season-select').value;
  const activities = resort.activities.filter((activity) => selected === 'all' || season(activity, resort) === selected);
  const location = [resort.name, resort.region, resort.country ? country.of(resort.country) : ''].filter(Boolean);
  $('map-location').textContent = location.join(' · ');
  $('map-message').hidden = false;
  $('map-message').textContent = '正在匹配下滑轨迹和雪道…';
  $('rank-empty').textContent = '正在匹配雪道…';
  const fileKey = `${resort.id}:${selected}`;
  const cached = datasets.get(fileKey);
  let map = cached?.map;
  let stats = cached?.stats;
  let source = '';
  if (!map) {
    try {
      map = await loadResortMap(resort);
    } catch {
      map = emptyMap;
      source = '雪道资料暂时不可用。下滑轨迹仍可查看。';
    }
  }
  if (token !== state.request) return;
  if (!stats) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (token !== state.request) return;
    stats = summarize(activities, resort.center, map, resort.convention, resort.areas);
    if (map !== emptyMap) {
      datasets.set(fileKey, { map, stats });
      if (datasets.size > 7) datasets.delete(datasets.keys().next().value);
    }
  }
  state.stats = stats;
  state.map = map;
  state.mapSource = source;
  setMetric('days', num.format(stats.days));
  setMetric('runs', num.format(stats.runs));
  setMetric('distance', km.format(stats.totalDist/1000));
  setMetric('vertical', num.format(stats.totalVertical));
  renderDifficulty(stats, source);
  renderRanking();
  renderExploration(stats, resort, selected);
  renderLegend();
  atlas.set(resort, map, stats, recenter);
  $('map-message').hidden = Boolean(stats.bounds);
  if (!stats.bounds) $('map-message').textContent = '这一范围内没有可绘制的下滑轨迹';
}

function showToast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

function updateReport(result) {
  Object.assign(report, result);
  const good = report.activities.filter((item) => item.segments.length).length;
  $('import-feedback').textContent = report.count ? `扫描了 ${report.count} 个档案，读取 ${good} 条带 GPS 的滑雪记录${report.errors.length ? `，${report.errors.length} 个档案无可绘制轨迹或读取失败` : ''}。` : '文件夹中没有找到支持的滑雪档案。';
  $('import-details').hidden = !report.errors.length;
  $('import-errors').replaceChildren(...report.errors.map((error) => dom('li', '', `${error.name} · ${error.message}`)));
}

function browserDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('slope-plus-local', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('imports');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function persist(result) {
  const db = await browserDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('imports', 'readwrite');
      transaction.objectStore('imports').put(result, 'current');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

async function restored() {
  const db = await browserDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('imports').objectStore('imports').get('current');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function useResult(result) {
  updateReport(result);
  state.demo = false;
  datasets.clear();
  let catalog;
  try { catalog = await catalogPromise; } catch { catalog = [[], {}]; }
  populateResorts(activitiesByResort(result.activities, catalog));
  await draw();
}

async function loadFiles(files, local = false, announce = true) {
  if (state.importing) return false;
  state.importing = true;
  $('choose-folder').disabled = $('choose-files').disabled = $('refresh-local').disabled = true;
  $('import-feedback').textContent = '正在读取滑雪档案…';
  $('import-details').hidden = true;
  if (!$('import-dialog').open && !state.resorts.length) $('map-message').textContent = '正在读取滑雪档案…';
  try {
    const result = await importActivities(files, (done, total) => {
      const message = `已读取 ${done} / ${total} 个档案…`;
      $('import-feedback').textContent = message;
      if (!$('import-dialog').open && !state.resorts.length) $('map-message').textContent = message;
    });
    const valid = result.activities.filter((activity) => activity.segments.length);
    if (valid.length) {
      await useResult(result);
      if (!local) persist(result).catch(() => showToast('本次记录已读取，刷新后需要重新导入。'));
      if (announce) showToast(`已载入 ${valid.length} 条滑雪记录 · ${state.resorts.length} 个雪场`);
      return true;
    }
    const previous = { ...report };
    updateReport(result);
    if (state.resorts.length) Object.assign(report, previous);
    else updateSource();
    return false;
  } catch (error) {
    $('import-feedback').textContent = `无法读取档案。${error.message}`;
    return false;
  } finally {
    state.importing = false;
    $('choose-folder').disabled = $('choose-files').disabled = $('refresh-local').disabled = false;
  }
}

async function readLocal(announce = true) {
  const response = await fetch('/local/files', { headers: localHeaders, signal: AbortSignal.timeout(5000) });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return false;
  const files = await response.json();
  state.local = true;
  $('refresh-local').hidden = false;
  const readers = files.map(({ name, id }) => ({ name, async arrayBuffer() {
    const file = await fetch(`/local/file?id=${encodeURIComponent(id)}`, { headers: localHeaders });
    if (!file.ok) throw new Error('无法读取本机文件');
    return file.arrayBuffer();
  } }));
  return loadFiles(readers, true, announce);
}

async function showDemo() {
  try {
    const [, aliases] = await catalogPromise;
    const [catalogId, , lat, lon, iso, region, convention, radius] = aliases['Mont Tremblant Ski Resort'];
    const resort = { id: catalogId, catalogId, name: 'Mont Tremblant', center: [lat, lon], country: iso, region, convention, radius, areas: { [catalogId]: '' } };
    const data = await loadResortMap(resort);
    if (state.resorts.length || state.importing) return;
    resort.activities = demoActivities(data);
    state.demo = true;
    populateResorts([resort]);
    await draw();
  } catch {
    await draw();
  }
}

function entryFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function droppedFiles(entry) {
  if (entry.isFile) return [await entryFile(entry)];
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const files = [];
  while (true) {
    const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return files;
    for (const child of entries) files.push(...await droppedFiles(child));
  }
}

$('folder-input').onchange = $('files-input').onchange = async (event) => {
  const input = event.currentTarget;
  const files = [...input.files];
  input.value = '';
  if (files.length && await loadFiles(files)) $('import-dialog').close();
};
$('choose-folder').onclick = () => $('folder-input').click();
$('choose-files').onclick = () => $('files-input').click();
$('refresh-local').onclick = async () => {
  try { if (await readLocal()) $('import-dialog').close(); }
  catch { $('import-feedback').textContent = '无法连接本机服务。请用启动文件打开网站或选择文件夹。'; }
};
const drop = $('drop-zone');
drop.ondragover = (event) => { event.preventDefault(); drop.classList.add('active'); };
drop.ondragleave = () => drop.classList.remove('active');
drop.ondrop = async (event) => {
  event.preventDefault();
  drop.classList.remove('active');
  const files = [...event.dataTransfer.files];
  const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  try {
    const found = entries.length ? (await Promise.all(entries.map(droppedFiles))).flat() : files;
    if (found.length && await loadFiles(found)) $('import-dialog').close();
  } catch {
    $('import-feedback').textContent = '无法读取拖入的文件夹，请点「选择文件夹」重试。';
  }
};

$('resort-select').onchange = () => { updateSeasons(); draw(); };
$('season-select').onchange = () => draw();
$('slope-estimate').onchange = () => renderDifficulty(state.stats, state.mapSource);
for (const button of document.querySelectorAll('[data-map]')) {
  button.onclick = () => {
    state.mode = button.dataset.map;
    for (const other of document.querySelectorAll('[data-map]')) other.setAttribute('aria-pressed', String(other === button));
    $('map-heading').textContent = state.mode === 'heat' ? '滑行热力图' : '雪场雪道图';
    atlas.setMode(state.mode);
    renderLegend();
  };
}
$('map-selection').onclick = () => selectTrail('', '');
$('more-trails').onclick = () => { state.expanded = !state.expanded; renderRanking(); };
$('import-button').onclick = () => $('import-dialog').showModal();
$('records-button').onclick = () => $('import-dialog').showModal();
$('method-button').onclick = () => $('method-dialog').showModal();
for (const dialog of document.querySelectorAll('dialog')) dialog.querySelector('.close-dialog').onclick = () => dialog.close();
renderDifficulty(null);

(async () => {
  if (browserLocal) {
    try { if (await readLocal(false)) return; } catch { /* Static local previews use the browser importer. */ }
  }
  try {
    const stored = await restored();
    if (stored?.activities.some((item) => item.segments.length)) {
      await useResult(stored);
      return;
    }
  } catch { /* The current page still supports importing when storage is disabled. */ }
  await showDemo();
})();
