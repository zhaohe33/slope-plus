import { gpsDistance } from './import.mjs';

const estimateGrades = ['green', 'blue', 'red', 'black', 'double'];
const maxAngle = 55;
const windowRadius = 45;

export function hasSlopeGrade(grade) {
  return estimateGrades.includes(grade);
}

export function slopeHistogram() {
  return new Float64Array(maxAngle + 1);
}

export function slopeBins(points) {
  const offsets = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) offsets[i] = offsets[i-1] + gpsDistance(points[i-1], points[i]);
  const bins = new Int8Array(points.length).fill(-1);
  let first = 0;
  let last = 0;
  for (let i = 1; i < points.length; i++) {
    const center = (offsets[i-1] + offsets[i])/2;
    while (offsets[first] < center-windowRadius) first++;
    while (last+1 < points.length && offsets[last+1] <= center+windowRadius) last++;
    const span = offsets[last]-offsets[first];
    if (span < 45 || last-first < 3) continue;
    let count = 0;
    let x = 0;
    let z = 0;
    let xx = 0;
    let zz = 0;
    let xz = 0;
    let firstElevation = Infinity;
    let lastElevation = -Infinity;
    const baseline = points[i-1][2] ?? points[i][2] ?? 0;
    for (let j = first; j <= last; j++) {
      if (points[j][2] == null) continue;
      const distance = offsets[j]-center;
      const altitude = points[j][2]-baseline;
      count++;
      x += distance;
      z += altitude;
      xx += distance*distance;
      zz += altitude*altitude;
      xz += distance*altitude;
      firstElevation = Math.min(firstElevation, offsets[j]);
      lastElevation = offsets[j];
    }
    if (count < 4 || count < (last-first+1)*.75 || lastElevation-firstElevation < 42) continue;
    const variance = xx-x*x/count;
    const covariance = xz-x*z/count;
    if (variance <= 0) continue;
    const gradient = covariance/variance;
    const residual = Math.sqrt(Math.max(0, (zz-z*z/count-covariance*gradient)/count));
    const angle = -Math.atan(gradient)*180/Math.PI;
    if (angle < -3 || angle > maxAngle || residual > 8) continue;
    bins[i] = Math.max(0, Math.round(angle));
  }
  return bins;
}

const sum = (bins) => bins.reduce((total, distance) => total + distance, 0);

export function mostRecordedGrade(distances) {
  let grade = null;
  let meters = 0;
  for (const candidate of estimateGrades) {
    const next = distances[candidate] || 0;
    if (next > 0 && next >= meters) {
      grade = candidate;
      meters = next;
    }
  }
  return grade;
}

function slopeBand(angle, convention, known) {
  if (angle < 10) return 'green';
  if (angle < 17) return convention === 'japan' ? 'red' : 'blue';
  if (angle < 24 && (convention === 'europe' || convention === 'japan' || known.red > 0)) return 'red';
  if (angle >= 34 && (convention === 'north_america' || known.double > 0)) return 'double';
  return 'black';
}

export function estimateSlopes(reference, unknown, fallback = {}) {
  const { convention, matched = {}, withoutSlope = {}, noRunGrade = 0 } = fallback;
  const profiles = Object.fromEntries(estimateGrades.map((key) => [key, { trails: 0, distance: 0, bins: slopeHistogram() }]));
  for (const { grade, bins } of reference.values()) {
    const distance = sum(bins);
    if (distance < 120) continue;
    const profile = profiles[grade];
    profile.trails++;
    profile.distance += distance;
    // Give each reference trail equal weight even when the user skis it repeatedly.
    for (let i = 0; i < bins.length; i++) profile.bins[i] += bins[i]/distance;
  }
  const sources = Object.entries(profiles).filter(([, profile]) => profile.trails > 0);
  const betterSources = sources.filter(([, profile]) => profile.trails >= 2 && profile.distance >= 480);
  const candidates = betterSources.length >= 2 ? betterSources : sources;
  const byGrade = { ...withoutSlope };
  const noSlopeDistance = noRunGrade + Object.values(withoutSlope).reduce((total, distance) => total+distance, 0);
  const resortGrade = mostRecordedGrade(matched);
  if (noRunGrade > 0) {
    const grade = resortGrade || 'black';
    byGrade[grade] = (byGrade[grade] || 0) + noRunGrade;
  }
  const smooth = [.09, .22, .38, .22, .09];
  let bandDistance = 0;
  for (let i = 0; i < unknown.length; i++) {
    if (!unknown[i]) continue;
    const scores = candidates.map(([grade, profile]) => {
      let score = 0;
      for (let j = 0; j < smooth.length; j++) {
        score += smooth[j]*(profile.bins[Math.max(0, Math.min(maxAngle, i+j-2))] || 0);
      }
      return { grade, score: score/profile.trails };
    });
    const best = Math.max(0, ...scores.map(({ score }) => score));
    let grade;
    if (scores.length >= 2 && best >= .002) {
      // The profiles follow difficulty order. Treat scores within 20% of the best as close.
      grade = scores.findLast(({ score }) => score >= best*.8).grade;
    } else {
      grade = slopeBand(i, convention, matched);
      bandDistance += unknown[i];
    }
    byGrade[grade] = (byGrade[grade] || 0) + unknown[i];
  }
  return { byGrade, distance: sum(unknown)+noSlopeDistance, bandDistance, noSlopeDistance, defaultDistance: resortGrade ? 0 : noRunGrade };
}
