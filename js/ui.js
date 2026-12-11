/**
 * ui.js — UI construction, event wiring, info panel, names-editor modal
 *
 * This module reads/writes the DOM; keep astronomy logic in astro.js etc.
 */

import { setPrintMode } from './theme.js';
import { BORTLE_PRESETS, nelm as bortleNelm, constellationStatus, effectiveLimit } from './visibility.js';
import { getLabel, getBn, isVerifiedBn, allNamesForEditor, setUserBn, clearUserBn, exportMergedNames, importNames } from './names.js';
import { toBanglaNum, toBanglaDate, precess, raDecToAltAz, riseTransitSet } from './astro.js';
import { pushHash, DEFAULT_LAYERS } from './urlstate.js';
import { exportSingle, exportMonth, exportYear, shareChart } from './export.js';

// ─── i18n ─────────────────────────────────────────────────────────────────────
let _i18n = { en: {}, bn: {} };
let _uiLang = 'en';

export async function loadI18n(base = './') {
  const [en, bn] = await Promise.all([
    fetch(new URL('js/i18n/en.json', base).href).then(r => r.json()),
    fetch(new URL('js/i18n/bn.json', base).href).then(r => r.json()),
  ]);
  _i18n = { en, bn };
}

export function t(key) {
  return (_i18n[_uiLang]?.[key]) || (_i18n['en']?.[key]) || key;
}

export function setUiLang(lang) {
  _uiLang = lang === 'bn' ? 'bn' : 'en';
  document.documentElement.lang = _uiLang;
  _applyI18n();
  _populateLocationSelect();
  populateBortleSelect();
}

function _applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    el.title = t(el.dataset.i18nTitle);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
}

// ─── Location presets ─────────────────────────────────────────────────────────
let _locations = [];

export function setLocations(locs) {
  _locations = locs;
  _populateLocationSelect();
}

function _populateLocationSelect() {
  const sel = document.getElementById('location-select');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '';
  for (const loc of _locations) {
    const opt = document.createElement('option');
    opt.value       = loc.id;
    opt.textContent = `${loc.nameBn || loc.name} (${loc.name})`;
    sel.appendChild(opt);
  }
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = t('locationCustom');
  sel.appendChild(custom);
  if (prev) sel.value = prev;
}

// ─── Bortle select ────────────────────────────────────────────────────────────

export function populateBortleSelect() {
  const sel = document.getElementById('bortle-select');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '';
  for (const p of BORTLE_PRESETS) {
    const opt = document.createElement('option');
    opt.value = p.bortle;
    opt.textContent = `${p.bortle}: ${p.label} (NELM ${p.nelm})`;
    sel.appendChild(opt);
  }
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = t('bortleCustom');
  sel.appendChild(custom);
  if (prev) sel.value = prev;
}

// ─── Info panel ───────────────────────────────────────────────────────────────

export function updateInfoPanel(state, computed) {
  const { sunAlt, moonAlt, moonPhaseData, twilight, bortlePreset, polarisMult } = computed;

  _setText('info-sun-rise',     _fmtTime(computed.sunRise, state));
  _setText('info-sun-set',      _fmtTime(computed.sunSet, state));
  _setText('info-twilight',     t('twilight_' + twilight));
  _setText('info-moon-rise',    _fmtTime(computed.moonRise, state));
  _setText('info-moon-set',     _fmtTime(computed.moonSet, state));
  _setText('info-moon-phase',   state.lang === 'bn' ? moonPhaseData.phaseBn : moonPhaseData.phaseName);
  _setText('info-moon-pct',     `${Math.round(moonPhaseData.fraction * 100)}%`);
  _setText('info-polaris-alt',  `${polarisMult.toFixed(1)}°`);
  _setText('info-nelm',         bortleNelm(state.bortle).toFixed(1));
  _setText('info-bortle',       `${state.bortle}`);
}

function _setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function _fmtTime(utcHours, state) {
  if (utcHours === null || utcHours === undefined) return '—';
  const bst = (utcHours + 6) % 24;
  const h = Math.floor(bst);
  const m = Math.round((bst - h) * 60);
  if (state.bnNums) return `${toBanglaNum(h)}:${toBanglaNum(String(m).padStart(2, '0'))}`;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ─── Visible tonight panel ────────────────────────────────────────────────────

export function updateVisibleTonightPanel(constellations, starMap, state, computed, onSelect) {
  const container = document.getElementById('visible-tonight');
  if (!container) return;

  const { jd, lat, lon, baseNelm, k, moonPen } = computed;
  container.innerHTML = '';

  const rows = [];
  for (const con of (constellations || [])) {
    if (!con.lines || con.ra == null) continue;

    // Altitude of the figure's centre point
    const ep = precess(con.ra, con.dec, jd);
    const { alt } = raDecToAltAz(ep.ra, ep.dec, jd, lat, lon);
    if (alt < 5) continue;

    // Visibility of the figure stars at this time and sky darkness
    const figure = [...new Set(con.lines.flat())]
      .map(id => starMap.get(id))
      .filter(Boolean)
      .map(st => {
        const e = precess(st[1], st[2], jd);
        return { mag: st[3], alt: raDecToAltAz(e.ra, e.dec, jd, lat, lon).alt };
      });
    const stat = constellationStatus(figure, baseNelm, k, moonPen);
    if (stat.status === 'hidden') continue;

    rows.push({ con, stat, alt, rts: riseTransitSet(con.ra, con.dec, jd, lat, lon) });
  }

  // Fully visible first, then by altitude
  rows.sort((a, b) => (b.stat.ratio - a.stat.ratio) || (b.alt - a.alt));

  for (const { con, stat, rts } of rows) {
    const div = document.createElement('div');
    div.className = `vt-row vt-${stat.status}`;
    div.tabIndex = 0;
    div.setAttribute('role', 'button');

    const labels = getLabel(state.lang, con.name, 'constellations', con.id);
    const badge  = stat.status === 'full'
      ? `<span class="badge badge-full">${t('full')}</span>`
      : `<span class="badge badge-partial">${t('partial')}</span>`;

    div.innerHTML = `
      <span class="vt-name">${labels[0]}<small>${labels[1] || ''}</small></span>
      ${badge}
      <span class="vt-time">${rts?.rise != null ? _fmtTime(rts.rise, state) : ''} – ${rts?.set != null ? _fmtTime(rts.set, state) : ''}</span>
    `;
    if (onSelect) {
      div.style.cursor = 'pointer';
      div.addEventListener('click', () => onSelect(con.id));
      div.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(con.id); }
      });
    }
    container.appendChild(div);
  }

  if (!rows.length) {
    container.innerHTML = `<p class="vt-empty">${t('noVisibleConstellations')}</p>`;
  }
}

// ─── Object info card (tap/click) ─────────────────────────────────────────────

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

function _fmtNum(val, state) {
  return state.bnNums ? toBanglaNum(val) : String(val);
}

function _fmtRA(raHours, state) {
  if (raHours == null) return '—';
  const totalSec = Math.round(((raHours % 24) + 24) % 24 * 3600);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return _fmtNum(`${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`, state);
}

function _fmtDec(decDeg, state) {
  if (decDeg == null) return '—';
  const sign = decDeg >= 0 ? '+' : '−';
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs);
  const m = Math.round((abs - d) * 60);
  return _fmtNum(`${sign}${String(d).padStart(2, '0')}° ${String(m).padStart(2, '0')}′`, state);
}

export function showInfoCard(obj, state, computed) {
  const card = document.getElementById('info-card');
  if (!card) return;

  const lang = state.lang || (_uiLang === 'bn' ? 'bn' : 'both');
  const labels = getLabel(lang, obj.name, obj.category, obj.conId || obj.dsoId);
  const bnName = getBn(obj.category, obj.name, obj.conId || obj.dsoId);
  const bnVerified = isVerifiedBn(obj.category, obj.name, obj.conId || obj.dsoId);

  const baseNelm = state.bortle === 'custom' && state.nelm != null
    ? state.nelm : bortleNelm(state.bortle);
  const k       = computed?.k ?? state.k ?? 0.3;
  const moonPen = computed?.moonPen ?? 0;
  const limit   = effectiveLimit(baseNelm, obj.alt ?? 90, k, moonPen);
  const isVis   = obj.category === 'constellations'
    ? (obj.alt ?? 0) > 0
    : (obj.mag != null ? obj.mag <= limit && (obj.alt ?? 0) > 0 : (obj.alt ?? 0) > 0);

  // Resolve constellation code to full localized name + IAU code
  let conDisplay = obj.con || '';
  if (obj.con && computed?.constellations) {
    const cObj = computed.constellations.find(c =>
      c.code?.toLowerCase() === obj.con.toLowerCase() || c.id === obj.con.toUpperCase()
    );
    if (cObj) {
      const cLabels = getLabel(lang, cObj.name, 'constellations', cObj.id);
      conDisplay = cLabels[1] ? `${cLabels[0]} · ${cLabels[1]} (${cObj.id})` : `${cLabels[0]} (${cObj.id})`;
    }
  }

  // Scientific identifier line (always accessible)
  const sciParts = [];
  if (obj.hipId) sciParts.push(`HIP ${obj.hipId}`);
  if (obj.bayer && obj.con) sciParts.push(`${obj.bayer} ${obj.con}`);
  else if (obj.bayer) sciParts.push(obj.bayer);
  if (obj.dsoId) sciParts.push(obj.dsoId);
  if (obj.conId) sciParts.push(obj.conId);
  if (bnName && labels[0] === bnName && obj.name && !labels[1]) {
    sciParts.unshift(obj.name);
  }
  const sciLine = sciParts.join(' · ');

  // Category label
  const catLabel = obj.category === 'stars' ? t('layerStars')
    : obj.category === 'planets' ? t('layerPlanets')
    : obj.category === 'constellations' ? t('constellation')
    : obj.dsoId ? t('dsoLabel')
    : t('category');

  // Secondary subtitle
  const subTitle = labels[1] || (bnName && labels[0] === bnName && obj.name !== bnName ? obj.name : '');

  // Rise / Transit / Set if ra/dec & jd provided
  let rtsStr = '';
  if (obj.ra != null && obj.dec != null && computed?.jd != null) {
    const rts = riseTransitSet(obj.ra, obj.dec, computed.jd, state.lat, state.lon);
    if (rts) {
      rtsStr = `${_fmtTime(rts.rise, state)} / ${_fmtTime(rts.transit, state)} / ${_fmtTime(rts.set, state)}`;
    }
  }

  const belowHorizon = obj.alt != null && obj.alt <= 0;

  card.innerHTML = `
    <button class="info-card-close" type="button" aria-label="Close">×</button>
    <div class="object-category">${_esc(catLabel)}</div>
    <h3>${_esc(labels[0])}</h3>
    ${subTitle ? `<p class="info-card-sub">${_esc(subTitle)}</p>` : ''}
    ${sciLine ? `<p class="info-card-id">${_esc(sciLine)}</p>` : ''}
    ${belowHorizon ? `<p class="info-card-note">${_esc(t('belowHorizonNotice'))}</p>` : ''}
    <dl class="info-dl-essential">
      ${obj.mag != null ? `<dt>${_esc(t('magnitude'))}</dt><dd>${_esc(_fmtNum(obj.mag.toFixed(2), state))}</dd>` : ''}
      <dt>${_esc(t('altitude'))}</dt><dd>${obj.alt != null ? _esc(_fmtNum(obj.alt.toFixed(1), state)) + '°' : '—'}</dd>
      <dt>${_esc(t('azimuth'))}</dt><dd>${obj.az != null ? _esc(_fmtNum(obj.az.toFixed(1), state)) + '°' : '—'}</dd>
      ${conDisplay ? `<dt>${_esc(t('constellation'))}</dt><dd>${_esc(conDisplay)}</dd>` : ''}
      <dt>${_esc(t('visible'))}</dt>
      <dd>${_esc(isVis ? t('yes') : t('no'))} (${_esc(t('atBortle'))} ${_esc(_fmtNum(state.bortle === 'custom' ? `NELM ${baseNelm.toFixed(1)}` : state.bortle, state))})</dd>
    </dl>
    <details class="info-more">
      <summary>${_esc(t('moreDetails'))}</summary>
      <dl class="info-dl-more">
        ${obj.hipId ? `<dt>${_esc(t('catalogueId'))}</dt><dd>HIP ${_esc(obj.hipId)}</dd>` : ''}
        ${obj.dsoId ? `<dt>${_esc(t('catalogueId'))}</dt><dd>${_esc(obj.dsoId)}</dd>` : ''}
        ${obj.conId ? `<dt>${_esc(t('catalogueId'))}</dt><dd>${_esc(obj.conId)}</dd>` : ''}
        ${obj.bayer ? `<dt>${_esc(t('bayerDesig'))}</dt><dd>${_esc(obj.bayer)}${obj.con ? ' ' + _esc(obj.con) : ''}</dd>` : ''}
        ${obj.ra != null ? `<dt>${_esc(t('equatorialCoords'))}</dt><dd>${_esc(_fmtRA(obj.ra, state))} · ${_esc(_fmtDec(obj.dec, state))}</dd>` : ''}
        ${obj.bv != null ? `<dt>${_esc(t('colorIndex'))}</dt><dd>${_esc(_fmtNum(obj.bv.toFixed(2), state))}</dd>` : ''}
        ${rtsStr ? `<dt>${_esc(t('riseTransitSet'))}</dt><dd>${_esc(rtsStr)}</dd>` : ''}
      </dl>
      ${bnName
        ? (bnVerified ? `<p class="info-bn-status">${_esc(t('verifiedBnName'))}</p>` : '')
        : `<p class="info-bn-status info-bn-fallback">${_esc(t('fallbackEnNotice'))}</p>`}
    </details>
  `;
  card.style.display = 'block';
  card.querySelector('.info-card-close').onclick = () => { card.style.display = 'none'; };
}

// ─── Names editor modal ───────────────────────────────────────────────────────

export function openNamesEditor(state) {
  let modal = document.getElementById('names-editor-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'names-editor-modal';
    modal.className = 'modal-overlay';
    document.body.appendChild(modal);
  }

  const entries = allNamesForEditor();
  const renderList = (filter) => {
    const rows = entries.filter(e =>
      !filter || (!e.shippedBn && !e.userBn)
    );
    return rows.map(e => `
      <tr data-cat="${e.category}" data-key="${e.englishKey}">
        <td>${e.category}</td>
        <td>${e.englishKey}</td>
        <td>${e.shippedBn || '<em>—</em>'}</td>
        <td><input type="text" class="bn-input" value="${e.userBn}" placeholder="Bangla name…"/></td>
        <td><input type="checkbox" class="verified-check" ${e.verified ? 'checked' : ''}/></td>
        <td><button class="btn-clear-bn" title="Revert">↩</button></td>
      </tr>
    `).join('');
  };

  modal.innerHTML = `
    <div class="modal-box modal-wide">
      <div class="modal-header">
        <h2 data-i18n="namesEditorTitle">Names Editor</h2>
        <button class="modal-close" aria-label="Close">×</button>
      </div>
      <div class="modal-toolbar">
        <label><input type="checkbox" id="ne-missing-filter"/> ${t('showMissingOnly')}</label>
        <button id="ne-import" class="btn btn-sm">${t('importJSON')}</button>
        <button id="ne-export" class="btn btn-sm">${t('exportJSON')}</button>
        <button id="ne-export-pr" class="btn btn-primary btn-sm">${t('exportForPR')}</button>
      </div>
      <div class="modal-body">
        <table class="names-table">
          <thead><tr>
            <th>${t('category')}</th>
            <th>${t('english')}</th>
            <th>${t('shipped')}</th>
            <th>${t('bangla')}</th>
            <th>${t('verified')}</th>
            <th></th>
          </tr></thead>
          <tbody id="ne-tbody">${renderList(false)}</tbody>
        </table>
      </div>
    </div>
  `;

  _applyI18n();

  modal.querySelector('.modal-close').onclick   = () => { modal.style.display = 'none'; };
  modal.querySelector('#ne-missing-filter').onchange = (e) => {
    modal.querySelector('#ne-tbody').innerHTML = renderList(e.target.checked);
    _bindNameEditorRows(modal);
  };

  modal.querySelector('#ne-export').onclick = () => {
    const json = JSON.stringify(exportMergedNames(), null, 2);
    _download(new Blob([json], { type: 'application/json' }), 'names_bn.json');
  };
  modal.querySelector('#ne-export-pr').onclick = () => {
    const json = JSON.stringify(exportMergedNames(), null, 2);
    _download(new Blob([json], { type: 'application/json' }), 'names_bn.json');
  };
  modal.querySelector('#ne-import').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json';
    inp.onchange = async () => {
      const text = await inp.files[0].text();
      importNames(JSON.parse(text));
      openNamesEditor(state);  // re-render
    };
    inp.click();
  };

  _bindNameEditorRows(modal);
  modal.style.display = 'flex';
}

function _bindNameEditorRows(modal) {
  modal.querySelectorAll('#ne-tbody tr').forEach(row => {
    const cat = row.dataset.cat;
    const key = row.dataset.key;
    const inp = row.querySelector('.bn-input');
    const chk = row.querySelector('.verified-check');
    const clr = row.querySelector('.btn-clear-bn');

    if (inp) inp.addEventListener('change', () => {
      setUserBn(cat, key, inp.value.trim(), chk?.checked || false);
    });
    if (chk) chk.addEventListener('change', () => {
      setUserBn(cat, key, inp?.value.trim() || '', chk.checked);
    });
    if (clr) clr.addEventListener('click', () => {
      clearUserBn(cat, key);
      inp && (inp.value = '');
    });
  });
}

// ─── Search ───────────────────────────────────────────────────────────────────

function _normSearch(str) {
  return String(str || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function _scoreMatch(terms, q) {
  let best = Infinity;
  for (const raw of terms) {
    if (!raw) continue;
    const s = _normSearch(raw);
    if (!s) continue;
    if (s === q) best = Math.min(best, 0);
    else if (s.startsWith(q)) best = Math.min(best, 1);
    else if (s.includes(q)) best = Math.min(best, 2);
  }
  return best;
}

export function setupSearch(data, stateOrGetter, onHighlight, onSelect = null) {
  const inp = document.getElementById('search-input');
  if (!inp) return;

  const wrap = inp.closest('.search-wrap') || inp.parentElement;
  let list = document.getElementById('search-results');
  if (!list && wrap) {
    list = document.createElement('ul');
    list.id = 'search-results';
    list.className = 'search-results hidden';
    list.setAttribute('role', 'listbox');
    wrap.appendChild(list);
  }

  let _results = [];
  let _activeIdx = -1;

  const getState = () => (typeof stateOrGetter === 'function' ? stateOrGetter() : stateOrGetter);

  const closeList = () => {
    list?.classList.add('hidden');
    _activeIdx = -1;
  };

  const buildCandidates = (q) => {
    const state = getState();
    const lang = state?.lang || 'both';
    const matches = [];

    // 1. Constellations
    for (const c of (data.constellations || [])) {
      const bn = getBn('constellations', c.name, c.id);
      const en = c.name.replace(/\s+/g, ' ');
      const score = _scoreMatch([bn, en, c.id, c.code], q);
      if (score < Infinity) {
        const labels = getLabel(lang, c.name, 'constellations', c.id);
        matches.push({
          score,
          sortMag: -5,
          hit: { type: 'constellation', obj: c },
          title: labels[0],
          sub: labels[1] || (bn && labels[0] === bn ? en : ''),
          meta: `${c.id} · ${t('constellation')}`,
        });
      }
    }

    // 2. Planets + Moon + Sun
    for (const p of (data.planets || [])) {
      const bn = getBn('planets', p.name);
      const score = _scoreMatch([bn, p.name], q);
      if (score < Infinity) {
        const labels = getLabel(lang, p.name, 'planets');
        matches.push({
          score,
          sortMag: p.mag ?? -2,
          hit: { type: 'planet', obj: p },
          title: labels[0],
          sub: labels[1] || (bn && labels[0] === bn ? p.name : ''),
          meta: t('layerPlanets'),
        });
      }
    }
    for (const body of [
      { key: 'Moon', type: 'moon', meta: t('moonLabel') },
      { key: 'Sun', type: 'sun', meta: t('sunLabel') },
    ]) {
      const bn = getBn('misc', body.key);
      const score = _scoreMatch([bn, body.key], q);
      if (score < Infinity) {
        const labels = getLabel(lang, body.key, 'misc');
        matches.push({
          score,
          sortMag: -10,
          hit: { type: body.type, obj: { name: body.key } },
          title: labels[0],
          sub: labels[1] || (bn && labels[0] === bn ? body.key : ''),
          meta: body.meta,
        });
      }
    }

    // 3. Bright & loaded faint stars (name, Bengali name, HIP ID, Bayer + constellation)
    const allStars = [...(data.stars || []), ...(data.faintStars || [])];
    for (const s of allStars) {
      const name = s[5];
      const bayer = s[6] || '';
      const con = s[7] || '';
      const hip = `HIP ${s[0]}`;
      const bayerCon = bayer && con ? `${bayer} ${con}` : bayer;
      const bn = name ? getBn('stars', name) : null;
      const score = _scoreMatch([bn, name, hip, String(s[0]), bayerCon, bayer], q);
      if (score < Infinity) {
        const displayEn = name || bayerCon || hip;
        const labels = name ? getLabel(lang, name, 'stars') : [displayEn];
        matches.push({
          score,
          sortMag: s[3] ?? 6,
          hit: { type: 'star', obj: s },
          title: labels[0],
          sub: labels[1] || (bn && labels[0] === bn ? displayEn : ''),
          meta: [hip, bayerCon, `mag ${s[3]?.toFixed(1) ?? '—'}`].filter(Boolean).join(' · '),
        });
      }
    }

    // 4. Deep-sky objects (Messier / NGC / Magellanic Clouds)
    for (const m of (data.messier || [])) {
      const [id, , , mag, , name] = m;
      const key = name || id;
      const bn = getBn('misc', key, id);
      const score = _scoreMatch([bn, name, id], q);
      if (score < Infinity) {
        const labels = getLabel(lang, key, 'misc', id);
        matches.push({
          score,
          sortMag: mag ?? 4,
          hit: { type: 'dso', obj: m },
          title: labels[0],
          sub: labels[1] || (bn && labels[0] === bn ? key : ''),
          meta: `${id} · ${t('dsoLabel')}`,
        });
      }
    }

    matches.sort((a, b) => (a.score - b.score) || (a.sortMag - b.sortMag));
    return matches.slice(0, 10);
  };

  const renderResults = (items, query) => {
    if (!list) return;
    _results = items;
    _activeIdx = -1;
    if (!query) { closeList(); return; }
    if (!items.length) {
      list.innerHTML = `<li class="search-empty">${_esc(t('searchNoResults'))}</li>`;
      list.classList.remove('hidden');
      return;
    }
    list.innerHTML = items.map((item, idx) => `
      <li class="search-item" role="option" data-idx="${idx}" aria-selected="false">
        <span class="search-item-main">
          <strong>${_esc(item.title)}</strong>
          ${item.sub ? `<small>${_esc(item.sub)}</small>` : ''}
        </span>
        <span class="search-item-meta">${_esc(item.meta)}</span>
      </li>
    `).join('');
    list.classList.remove('hidden');

    list.querySelectorAll('.search-item').forEach(li => {
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const item = _results[Number(li.dataset.idx)];
        if (item) chooseItem(item);
      });
    });
  };

  const chooseItem = (item) => {
    inp.value = item.title;
    closeList();
    onHighlight(item.hit);
    onSelect?.(item.hit);
  };

  inp.addEventListener('input', () => {
    const q = _normSearch(inp.value);
    if (!q) {
      closeList();
      onHighlight(null);
      return;
    }
    const items = buildCandidates(q);
    renderResults(items, q);
    onHighlight(items[0]?.hit || null);
  });

  inp.addEventListener('keydown', (e) => {
    if (!_results.length) {
      if (e.key === 'Escape') { closeList(); inp.blur(); }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      _activeIdx = (_activeIdx + 1) % _results.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      _activeIdx = (_activeIdx - 1 + _results.length) % _results.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      chooseItem(_results[_activeIdx >= 0 ? _activeIdx : 0]);
      return;
    } else if (e.key === 'Escape') {
      closeList();
      return;
    } else {
      return;
    }
    list?.querySelectorAll('.search-item').forEach((li, i) => {
      li.classList.toggle('active', i === _activeIdx);
      li.setAttribute('aria-selected', String(i === _activeIdx));
    });
  });

  inp.addEventListener('blur', () => {
    setTimeout(closeList, 120);
  });
}

// ─── Layer toggles ────────────────────────────────────────────────────────────

export function setupLayerToggles(state, onChange) {
  const container = document.getElementById('layer-toggles');
  if (!container) return;

  const layerDefs = [
    { id: 'stars',         label: 'Stars',               labelKey: 'layerStars' },
    { id: 'starColors',    label: 'Star Colors',          labelKey: 'layerStarColors' },
    { id: 'constellLines', label: 'Constellation Lines',  labelKey: 'layerConstLines' },
    { id: 'constellNames', label: 'Constellation Names',  labelKey: 'layerConstNames' },
    { id: 'starNames',     label: 'Star Names',           labelKey: 'layerStarNames' },
    { id: 'boundaries',   label: 'Boundaries',            labelKey: 'layerBoundaries' },
    { id: 'grid',          label: 'Alt/Az Grid',          labelKey: 'layerGrid' },
    { id: 'ecliptic',      label: 'Ecliptic',             labelKey: 'layerEcliptic' },
    { id: 'equator',       label: 'Equator',              labelKey: 'layerEquator' },
    { id: 'milkyway',      label: 'Milky Way',            labelKey: 'layerMilkyWay' },
    { id: 'planets',       label: 'Planets',              labelKey: 'layerPlanets' },
    { id: 'moon',          label: 'Moon',                 labelKey: 'layerMoon' },
    { id: 'sun',           label: 'Sun',                  labelKey: 'layerSun' },
    { id: 'dso',           label: 'Deep Sky Objects',     labelKey: 'layerDSO' },
    { id: 'compass',       label: 'Compass',              labelKey: 'layerCompass' },
    { id: 'horizon',       label: 'Horizon',              labelKey: 'layerHorizon' },
  ];

  container.innerHTML = '';
  for (const { id, labelKey } of layerDefs) {
    const label  = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type    = 'checkbox';
    checkbox.id      = `layer-${id}`;
    checkbox.checked = (state.layers || DEFAULT_LAYERS).includes(id);
    checkbox.addEventListener('change', () => {
      const active = Array.from(container.querySelectorAll('input[type=checkbox]'))
        .filter(c => c.checked).map(c => c.id.replace('layer-', ''));
      state.layers = active;
      onChange(state);
    });
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(' '));
    const span = document.createElement('span');
    span.dataset.i18n = labelKey;
    span.textContent = t(labelKey) || labelKey;
    label.appendChild(span);
    container.appendChild(label);
  }
}

// ─── Export panel ─────────────────────────────────────────────────────────────

export function setupExportPanel(state, data, locations) {
  const form = document.getElementById('export-form');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd    = new FormData(form);
    const scope = fd.get('export-scope');
    const fmt   = fd.get('export-format') || 'png';
    const res   = parseInt(fd.get('export-res') || '2048', 10);
    const size  = { w: res, h: res };
    const locName = locations.find(l => l.id === state.loc)?.name || '';

    const printMode = fd.get('export-print') === 'on';
    const bar    = document.getElementById('export-progress');
    const prog   = document.getElementById('export-progress-bar');
    const cancel = { cancel: false };
    bar && (bar.style.display = 'block');

    const onProgress = (p) => {
      if (prog) prog.style.width = `${Math.round(p * 100)}%`;
    };

    setPrintMode(printMode);
    try {
      if (scope === 'single') {
        await exportSingle(state, data, { size, format: fmt, locationName: locName });
      } else if (scope === 'month') {
        const yr   = parseInt(fd.get('export-year'), 10);
        const mo   = parseInt(fd.get('export-month'), 10);
        const freq = fd.get('export-freq') || 'everynight';
        await exportMonth(state, yr, mo, freq, data, { size, format: fmt, locationName: locName, onProgress, cancelRef: cancel });
      } else if (scope === 'year') {
        const yr = parseInt(fd.get('export-year'), 10);
        await exportYear(state, yr, data, { size, format: fmt, locationName: locName, onProgress });
      }
    } finally {
      setPrintMode(false);
      bar && (bar.style.display = 'none');
    }
  });
}

// ─── Toast notifications ──────────────────────────────────────────────────────

export function showToast(message, duration = 3000, action = null) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.onclick     = action.fn;
    toast.appendChild(btn);
  }
  toast.className = 'toast toast-show';
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => { toast.className = 'toast'; }, duration);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function _download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
}
