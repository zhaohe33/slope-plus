const mainGrades = new Set(['green', 'blue', 'red', 'black', 'double']);

export function explorationCatalog(trails, areas) {
  const routes = new Map();
  const byPart = new Map();
  for (const trail of trails) {
    const area = trail.areaIds?.find((id) => Object.hasOwn(areas, id));
    if (!area || !trail.named || !trail.length) continue;
    const key = JSON.stringify([area, trail.catalogKey, trail.grade]);
    if (!routes.has(key)) {
      routes.set(key, { key, name: trail.name, area: areas[area], grade: trail.grade, length: 0 });
    }
    const route = routes.get(key);
    route.length += trail.length;
    byPart.set(trail.id, route);
  }
  return { routes, byPart };
}

export function explorationProgress(catalog, visited) {
  const byGrade = {};
  for (const route of catalog.routes.values()) {
    byGrade[route.grade] ??= { visited: 0, total: 0, trails: [] };
    const group = byGrade[route.grade];
    const seen = visited.has(route.key);
    group.total++;
    if (seen) group.visited++;
    group.trails.push({ name: route.name, area: route.area, seen });
  }
  for (const group of Object.values(byGrade)) {
    group.trails.sort((a, b) => Number(a.seen)-Number(b.seen) || a.name.localeCompare(b.name) || a.area.localeCompare(b.area));
  }
  return { visited: visited.size, total: catalog.routes.size, byGrade };
}

export function achievementBadges(stats) {
  const progress = stats?.exploration;
  const rated = Object.entries(progress?.byGrade || {}).filter(([grade]) => mainGrades.has(grade));
  const visitedColors = rated.filter(([, group]) => group.visited > 0).length;
  const hard = ['black', 'double'].map((grade) => progress?.byGrade[grade]);
  const hardTotal = hard.reduce((total, group) => total+(group?.total || 0), 0);
  const hardVisited = hard.reduce((total, group) => total+(group?.visited || 0), 0);
  const trailCount = progress?.total || 0;
  return [
    { id: 'first', name: '初次下滑', icon: 'skis', tone: 'spruce', goal: '完成第一趟下滑', value: stats?.runs, target: 1, unit: '趟' },
    { id: 'regular', name: '雪场熟客', icon: 'calendar', tone: 'spruce', goal: '在这个雪场滑满 5 天', value: stats?.days, target: 5, unit: '天' },
    { id: 'distance', name: '百公里', icon: 'route', tone: 'ice', goal: '累计滑行 100 公里', value: (stats?.totalDist || 0)/1000, target: 100, unit: '公里' },
    { id: 'laps', name: '百趟挑战', icon: 'drop', tone: 'ice', goal: '累计完成 100 趟下滑', value: stats?.runs, target: 100, unit: '趟' },
    { id: 'colors', name: '全色挑战', icon: 'layers', tone: 'plum', goal: '每种已收录的雪道颜色至少滑一条', value: visitedColors, target: rated.length, unit: '种' },
    { id: 'diamonds', name: '黑道先锋', icon: 'diamond', tone: 'plum', goal: hardTotal ? `滑过 ${Math.min(5, hardTotal)} 条不同的黑道或双黑道` : '滑过不同的黑道或双黑道', value: hardVisited, target: Math.min(5, hardTotal), unit: '条' },
    { id: 'explorer', name: '雪道探索者', icon: 'map', tone: 'amber', goal: '滑过至少一半已收录雪道', value: progress?.visited, target: Math.ceil(trailCount/2), unit: '条' },
    { id: 'complete', name: '雪道全收集', icon: 'medal', tone: 'amber', goal: '滑过全部已收录雪道', value: progress?.visited, target: trailCount, unit: '条' },
  ].map((badge) => ({ ...badge, value: badge.value || 0, unlocked: badge.target > 0 && badge.value >= badge.target }));
}
