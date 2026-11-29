/**
 * tests/upgrade.test.js — fitConstellationView, custom NELM visibility,
 * constellation data integrity, Moon position, Bangla phase names.
 */
import { readFileSync } from 'node:fs';
import { fitConstellationView, projectAllSky } from '../js/projection.js';
import { effectiveLimit, isVisible, nelm } from '../js/visibility.js';
import { computeMoonPosition, moonPhase, dateToJD } from '../js/astro.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.log(`  ✗ ${name}: ${e.message}`); failed++; }
}
const ok = (c, m) => { if (!c) throw new Error(m); };

console.log('\n=== Taradekho upgrade unit tests ===');

test('fitConstellationView: figure is centred and fits inside padded viewport', () => {
  const pts = [{ alt: 40, az: 100 }, { alt: 60, az: 140 }, { alt: 50, az: 120 }, { alt: 35, az: 130 }];
  const W = 800, H = 600, pad = 60;
  const { cx, cy, R } = fitConstellationView(pts, W, H, pad);
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const p of pts) {
    const q = projectAllSky(p.alt, p.az, cx, cy, R);
    minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
    minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
  }
  ok(minX >= pad - 1 && maxX <= W - pad + 1, `x range ${minX}..${maxX}`);
  ok(minY >= pad - 1 && maxY <= H - pad + 1, `y range ${minY}..${maxY}`);
  ok(Math.abs((minX + maxX) / 2 - W / 2) < 1 && Math.abs((minY + maxY) / 2 - H / 2) < 1, 'not centred');
  ok(maxX - minX > 0.9 * (W - 2 * pad) || maxY - minY > 0.9 * (H - 2 * pad), 'did not scale up to fill viewport');
});

test('fitConstellationView: empty input falls back to canvas centre', () => {
  const r = fitConstellationView([], 400, 300, 40);
  ok(r.cx === 200 && r.cy === 150 && r.R === 110, JSON.stringify(r));
});

test('custom NELM drives visibility (higher NELM shows fainter stars)', () => {
  ok(isVisible(5.5, 80, 6.0, 0.3, 0), '5.5 mag should be visible at NELM 6.0');
  ok(!isVisible(5.5, 80, 4.5, 0.3, 0), '5.5 mag should be hidden at NELM 4.5');
  ok(effectiveLimit(6.0, 80, 0.3, 0) > effectiveLimit(4.5, 80, 0.3, 0), 'limit not monotonic in NELM');
});

test('effectiveLimit falls with lower altitude and with Moon penalty', () => {
  ok(effectiveLimit(6, 10, 0.3, 0) < effectiveLimit(6, 80, 0.3, 0), 'extinction not applied');
  ok(effectiveLimit(6, 60, 0.3, 1.5) < effectiveLimit(6, 60, 0.3, 0), 'moon penalty not applied');
});

test('constellations.json has no duplicate ids and 88 entries', () => {
  const c = JSON.parse(readFileSync(new URL('../data/constellations.json', import.meta.url), 'utf8'));
  const ids = c.map(x => x.id);
  ok(new Set(ids).size === ids.length, `duplicates: ${ids.filter((x, i) => ids.indexOf(x) !== i)}`);
  ok(c.length === 88, `expected 88, got ${c.length}`);
});

test('analytic Moon position is close to a known value (2000-01-01 12:00 UT)', () => {
  // Meeus ex.: Moon on 1992-04-12 0h TD → RA 134.7°(8.98h), Dec +13.8°
  const jd = 2448724.5;
  const m = computeMoonPosition(jd, null);
  ok(m.source === 'analytic', 'should use analytic fallback without Astronomy');
  ok(Math.abs(m.ra - 8.98) < 0.1, `RA ${m.ra}`);
  ok(Math.abs(m.dec - 13.8) < 1.0, `Dec ${m.dec}`);
});

test('Moon is not simply opposite the Sun (new vs full differ by ~12h)', () => {
  const newMoon = computeMoonPosition(dateToJD(new Date(Date.UTC(2026, 10, 9, 12))), null);
  const fullMoon = computeMoonPosition(dateToJD(new Date(Date.UTC(2026, 10, 24, 12))), null);
  let gap = Math.abs(newMoon.ra - fullMoon.ra);
  gap = Math.min(gap, 24 - gap);                 // wrap-around angular gap in hours
  ok(Math.abs(gap - 12) < 2.5, `RA gap between new and full moon: ${gap.toFixed(2)}h`);
});

test('Bangla phase labels: waxing crescent is not কৃষ্ণ (waning)', () => {
  const waxing = moonPhase(dateToJD(new Date(Date.UTC(2026, 10, 12, 12)))); // ~3 days after new moon
  ok(waxing.age > 1.85 && waxing.age < 7.38, `age ${waxing.age}`);
  ok(!waxing.phaseBn.includes('কৃষ্ণ'), waxing.phaseBn);
  ok(waxing.phaseBn.includes('শুক্ল'), waxing.phaseBn);
});

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
