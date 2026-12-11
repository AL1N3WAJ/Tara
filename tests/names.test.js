/**
 * tests/names.test.js — Bengali naming, i18n parity, and disambiguation tests
 */
import { readFileSync } from 'node:fs';
import { loadNames, getBn, getLabel, isVerifiedBn } from '../js/names.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.log(`  ✗ ${name}: ${e.message}`); failed++; }
}
const ok = (c, m) => { if (!c) throw new Error(m); };

// Stub fetch to load local data/names_bn.json
globalThis.fetch = async (url) => {
  const path = url.includes('names_bn.json')
    ? new URL('../data/names_bn.json', import.meta.url)
    : null;
  if (!path) return { ok: false, statusText: 'Not found' };
  const text = readFileSync(path, 'utf8');
  return { ok: true, json: async () => JSON.parse(text) };
};

await loadNames('http://localhost/');

console.log('\n=== Taradekho names & i18n unit tests ===');

test('verified Bengali star names load and resolve accurately', () => {
  ok(getBn('stars', 'Sirius') === 'লুব্ধক', `Sirius: ${getBn('stars', 'Sirius')}`);
  ok(getBn('stars', 'Polaris') === 'ধ্রুবতারা', `Polaris: ${getBn('stars', 'Polaris')}`);
  ok(getBn('stars', 'Elnath') === 'অগ্নি', `Elnath: ${getBn('stars', 'Elnath')}`);
  ok(getBn('stars', 'Alnitak') === 'ঊষা', `Alnitak: ${getBn('stars', 'Alnitak')}`);
  ok(isVerifiedBn('stars', 'Sirius') === true, 'Sirius should be verified');
  ok(isVerifiedBn('stars', 'Elnath') === true, 'Elnath should be verified');
  ok(isVerifiedBn('stars', 'Alnitak') === true, 'Alnitak should be verified');
});

test('untranslated stars fall back gracefully to English', () => {
  ok(getBn('stars', 'Adhara') === null, 'Adhara should have no invented bn');
  const lbl = getLabel('bn', 'Adhara', 'stars');
  ok(lbl.length === 1 && lbl[0] === 'Adhara', JSON.stringify(lbl));
});

test('getLabel handles en, bn, and both modes', () => {
  const en = getLabel('en', 'Vega', 'stars');
  const bn = getLabel('bn', 'Vega', 'stars');
  const both = getLabel('both', 'Vega', 'stars');
  ok(en.length === 1 && en[0] === 'Vega', JSON.stringify(en));
  ok(bn.length === 1 && bn[0] === 'অভিজিৎ', JSON.stringify(bn));
  ok(both.length === 2 && both[0] === 'অভিজিৎ' && both[1] === 'Vega', JSON.stringify(both));
});

test('constellations CIR vs PYX disambiguate cleanly', () => {
  const cir = getBn('constellations', 'Compass', 'CIR');
  const pyx = getBn('constellations', 'Compass', 'PYX');
  ok(cir === 'বৃত্তমণ্ডল', `CIR: ${cir}`);
  ok(pyx === 'পিক্সিস', `PYX: ${pyx}`);
  ok(cir !== pyx, 'CIR and PYX must have distinct Bengali names');
});

test('all 88 constellations in constellations.json have Bengali names', () => {
  const cons = JSON.parse(readFileSync(new URL('../data/constellations.json', import.meta.url), 'utf8'));
  for (const c of cons) {
    const bn = getBn('constellations', c.name, c.id);
    ok(bn && bn.trim().length > 0, `Missing Bengali name for ${c.id} (${c.name})`);
  }
});

test('i18n en.json and bn.json have identical keys and non-empty values', () => {
  const en = JSON.parse(readFileSync(new URL('../js/i18n/en.json', import.meta.url), 'utf8'));
  const bn = JSON.parse(readFileSync(new URL('../js/i18n/bn.json', import.meta.url), 'utf8'));
  const enKeys = Object.keys(en).sort();
  const bnKeys = Object.keys(bn).sort();
  const missingInBn = enKeys.filter(k => !(k in bn));
  const missingInEn = bnKeys.filter(k => !(k in en));
  ok(missingInBn.length === 0, `Missing in bn.json: ${missingInBn.join(', ')}`);
  ok(missingInEn.length === 0, `Missing in en.json: ${missingInEn.join(', ')}`);
  for (const k of bnKeys) {
    ok(typeof bn[k] === 'string' && bn[k].trim().length > 0, `Empty bn.json key: ${k}`);
  }
});

test('names_bn.json has no uncertain (?) placeholders or duplicate constellation bn names', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/names_bn.json', import.meta.url), 'utf8'));
  for (const [k, v] of Object.entries(raw.stars)) {
    ok(!String(v.bn || '').includes('?'), `Uncertain marker (?) in star "${k}": ${v.bn}`);
  }
  const seen = new Map();
  for (const [k, v] of Object.entries(raw.constellations)) {
    if (k === 'Compass') continue; // legacy fallback alias for Pyxis
    const bn = v.bn?.trim();
    ok(!seen.has(bn), `Duplicate constellation bn "${bn}" on ${k} and ${seen.get(bn)}`);
    seen.set(bn, k);
  }
});

console.log(`\nResults: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
