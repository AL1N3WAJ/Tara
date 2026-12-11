/**
 * main.js — Application entry point for Taradekho Star Chart
 *
 * Orchestrates: data loading, state init from URL hash, rendering loop,
 * user interaction (controls, search, zoom/pan, touch), live updates.
 */

import { renderChart, computeLayout, projectPoint } from './render.js';
import { initTheme, applyTheme, getTheme, getBaseTheme } from './theme.js';
import { parseHash, pushHash, getBase, parseDate, todayUTC, DEFAULT_LAYERS } from './urlstate.js';
import { loadNames } from './names.js';
import { loadI18n, setUiLang, t, updateInfoPanel, updateVisibleTonightPanel,
         showInfoCard, openNamesEditor, setupSearch, setupLayerToggles,
         setupExportPanel, populateBortleSelect, setLocations, showToast } from './ui.js';
import { bstToUtc, dateToJD, jdToGMST, gmstToLST, raDecToAltAz,
         sunPosition, moonPhase, riseTransitSet, precess, toBanglaDate, toBanglaNum,
         computeMoonPosition, computePlanetsAt } from './astro.js';
import { nelm as bortleNelm, constellationStatus, effectiveLimit, isVisible, moonPenalty as calcMoonPenalty } from './visibility.js';
import { getLabel } from './names.js';
import { projectAllSky, unprojectAllSky } from './projection.js';
import { sensorsSupported, requestSensorPermission, startSensors, stopSensors } from './sensors.js';

// ─── Constants ────────────────────────────────────────────────────────────────
const BASE = getBase();
let _faintLoaded = false;
let _liveTimer   = null;
let _state       = null;
let _data        = { stars: [], faintStars: [], constellations: [], milkyway: null, messier: [], locations: [], boundaries: [] };
let _planets     = [];
let _highlighted = null;

// ─── Live "point at sky" mode ────────────────────────────────────────────────
let _live = { on: false, az: 0, alt: 30, roll: 0, prevFov: null };

/** State used for drawing/hit-testing: live pointing overrides the chart mode. */
function _eff() {
  if (!_state || !_live.on) return _state;
  return { ..._state, mode: 'directional', live: { az: _live.az, alt: _live.alt, roll: _live.roll } };
}

// ─── Canvas setup ─────────────────────────────────────────────────────────────
const canvas  = document.getElementById('star-canvas');
const ctx     = canvas.getContext('2d');

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const dim  = Math.min(rect.width, rect.height, window.innerWidth, window.innerHeight);
  const w = _live.on ? Math.min(rect.width, window.innerWidth)   : dim;   // live view fills the area
  const h = _live.on ? Math.min(rect.height, window.innerHeight) : dim;
  canvas.width  = Math.round(w * window.devicePixelRatio);
  canvas.height = Math.round(h * window.devicePixelRatio);
  canvas.style.width  = w + 'px';
  canvas.style.height = h + 'px';
  scheduleRender();
}

// ─── Render scheduler ─────────────────────────────────────────────────────────
let _renderPending = false;
function scheduleRender() {
  if (_renderPending) return;
  _renderPending = true;
  requestAnimationFrame(async () => {
    _renderPending = false;
    if (!_state) return;
    const es = _eff();
    canvas.dataset.mode = es.mode;   // lets CSS square the corners outside all-sky mode
    const size = { w: canvas.width, h: canvas.height };
    // Compute planets from astronomy-engine if available
    _planets = computePlanets(_state);
    _data.planets = _planets;
    const dataWithPlanets = _data;
    await renderChart(ctx, es, size, dataWithPlanets, {
      highlighted: _highlighted,
      zoom: _zoom,
      panX: _panX,
      panY: _panY,
    });
    _updateComputedInfo();
  });
}

// ─── Computed info update ─────────────────────────────────────────────────────
function _updateComputedInfo() {
  if (!_state) return;
  const { year, month, day } = parseDate(_state.date);
  const utcDate  = bstToUtc(year, month, day, _state.hour, _state.minute, 0);
  const jd       = dateToJD(utcDate);
  const lat      = _state.lat;
  const lon      = _state.lon;

  const sunPos   = sunPosition(jd);
  const sunAltAz = raDecToAltAz(sunPos.ra, sunPos.dec, jd, lat, lon);
  const moon     = moonPhase(jd);
  const moonEq   = computeMoonPosition(jd, utcDate, lat, lon);
  const moonRa   = moonEq.ra;
  const moonDec  = moonEq.dec;
  const moonAltAz = raDecToAltAz(moonRa, moonDec, jd, lat, lon);
  const baseNelm = _baseNelm();
  const k        = _state.k ?? 0.3;
  const moonPen  = _state.moonPenaltyEnabled
    ? calcMoonPenalty(moon.fraction, moonAltAz.alt, 0, 45, moonAltAz.az, true) : 0;

  const polarisAltAz = raDecToAltAz(2.5303, 89.264, jd, lat, lon); // Polaris RA/Dec approx.

  const sunRTS  = riseTransitSet(sunPos.ra,  sunPos.dec,  jd, lat, lon);
  const moonRTS = riseTransitSet(moonRa, moonDec, jd, lat, lon);

  updateInfoPanel(_state, {
    sunAlt: sunAltAz.alt, moonAlt: moonAltAz.alt,
    moonPhaseData: moon,
    twilight: (() => {
      const a = sunAltAz.alt;
      if (a > 0) return 'day';
      if (a > -6) return 'civil';
      if (a > -12) return 'nautical';
      if (a > -18) return 'astronomical';
      return 'night';
    })(),
    bortlePreset: _state.bortle,
    polarisMult: polarisAltAz.alt,
    sunRise: sunRTS.rise, sunSet: sunRTS.set,
    moonRise: moonRTS.rise, moonSet: moonRTS.set,
  });

  // Update Bangla date if enabled
  const bnDateEl = document.getElementById('bn-date-display');
  if (bnDateEl) {
    bnDateEl.classList.toggle('hidden', !_state.bnCal);
    if (_state.bnCal) {
      const bd = toBanglaDate(year, month, day);
      bnDateEl.textContent = `${bd.monthName} ${_state.bnNums ? toBanglaNum(bd.day) : bd.day}, ${_state.bnNums ? toBanglaNum(bd.year) : bd.year}`;
    }
  }

  // Visible Tonight panel (memoised: only recompute when inputs change)
  const key = [_state.date, _state.hour, _state.minute, lat, lon, baseNelm, k, moonPen.toFixed(2), _state.lang, _state.bnNums].join('|');
  if (key !== _vtKey) {
    _vtKey = key;
    const starMap = new Map(_data.stars.map(st => [st[0], st]));
    updateVisibleTonightPanel(_data.constellations, starMap, _state,
      { jd, lat, lon, baseNelm, k, moonPen },
      id => { applyState({ mode: 'constellation', conId: id }); _syncFormValues(); });
  }
}

let _vtKey = '';

/** Base NELM honouring the custom-NELM slider. */
function _baseNelm() {
  return _state.bortle === 'custom' && _state.nelm != null ? _state.nelm : bortleNelm(_state.bortle);
}

// ─── Planet computation ───────────────────────────────────────────────────────
function computePlanets(state) {
  const { year, month, day } = parseDate(state.date);
  const utcDate = bstToUtc(year, month, day, state.hour, state.minute, 0);
  return computePlanetsAt(utcDate, state.lat, state.lon);   // [] if astronomy-engine unavailable
}

// ─── Faint star lazy loading ──────────────────────────────────────────────────
async function maybeLoadFaintStars(state) {
  const baseNelm = bortleNelm(state.bortle);
  if (!_faintLoaded && baseNelm > 6.5) {
    try {
      const url = new URL('data/stars_faint.json', BASE);
      const res = await fetch(url.href);
      if (res.ok) {
        _data.faintStars = await res.json();
        _faintLoaded = true;
      }
    } catch (e) {
      console.warn('Could not load faint stars:', e.message);
    }
  }
}

// ─── Data loading ─────────────────────────────────────────────────────────────
async function loadData() {
  const files = ['stars_bright.json', 'constellations.json', 'milkyway.json',
                 'messier.json', 'names_bn.json', 'locations.json', 'boundaries.json'];

  const urls = files.map(f => new URL(`data/${f}`, BASE).href);

  const [stars, constellations, milkyway, messier, _names, locations, boundaries] =
    await Promise.all(urls.map(u => fetch(u).then(r => r.json()).catch(() => null)));

  _data.stars          = stars           || [];
  _data.constellations = constellations  || [];
  _data.milkyway       = milkyway;
  _data.messier        = messier         || [];
  _data.locations      = locations       || [];
  _data.boundaries     = boundaries      || [];

  setLocations(_data.locations);
}

function _syncStatusReadout() {
  const s = _state;
  if (!s) return;
  const pad = n => String(n).padStart(2, '0');
  const loc = _data.locations.find(l => l.id === s.loc);
  const locLabel = s.loc === 'custom'
    ? (loc?.name || t('locationCustom'))
    : (loc?.nameBn && (s.lang === 'bn' || document.documentElement.lang === 'bn') ? loc.nameBn : loc?.name || 'Bangladesh');
  const rawTime = `${pad(s.hour)}:${pad(s.minute)}`;
  const timeLabel = `${s.bnNums ? toBanglaNum(rawTime) : rawTime} BST`;
  const chartLocation = document.getElementById('chart-status-location');
  const td = document.getElementById('time-display');
  if (chartLocation) chartLocation.textContent = locLabel;
  if (td) td.textContent = timeLabel;
}

// ─── State mutations ──────────────────────────────────────────────────────────
function applyState(newState) {
  _state = { ..._state, ...newState };
  pushHash(_state);
  _syncConditionalUI();
  _syncStatusReadout();
  maybeLoadFaintStars(_state);
  scheduleRender();
}

// ─── Control wiring ───────────────────────────────────────────────────────────
function wireControls() {
  // Location select
  const locSel = document.getElementById('location-select');
  locSel?.addEventListener('change', () => {
    const loc = _data.locations.find(l => l.id === locSel.value);
    if (loc) {
      applyState({ loc: loc.id, lat: loc.lat, lon: loc.lon });
    } else if (locSel.value === 'custom') {
      applyState({ loc: 'custom' });
    }
  });

  // Manual lat/lon
  document.getElementById('input-lat')?.addEventListener('change', e => applyState({ lat: parseFloat(e.target.value), loc: 'custom' }));
  document.getElementById('input-lon')?.addEventListener('change', e => applyState({ lon: parseFloat(e.target.value), loc: 'custom' }));

  // GPS button
  document.getElementById('btn-gps')?.addEventListener('click', () => {
    if (!navigator.geolocation) { showToast(t('gpsNotSupported')); return; }
    navigator.geolocation.getCurrentPosition(pos => {
      applyState({ lat: pos.coords.latitude, lon: pos.coords.longitude, loc: 'custom' });
      showToast(t('gpsLocated'));
    }, () => showToast(t('gpsError')));
  });

  // Date input
  document.getElementById('input-date')?.addEventListener('change', e => applyState({ date: e.target.value }));

  // Time input
  document.getElementById('input-time')?.addEventListener('change', e => {
    const [h, m] = e.target.value.split(':').map(Number);
    applyState({ hour: h, minute: m });
  });

  // Now button (live updates)
  document.getElementById('btn-now')?.addEventListener('click', () => startClock(true));
  window.__startClock = startClock;
  function startClock(toast) {
    clearInterval(_liveTimer);
    const tick = () => {
      const now = new Date();
      // Convert UTC to BST (UTC+6)
      const bst = new Date(now.getTime() + 6 * 3600000);
      const h   = bst.getUTCHours();
      const m   = bst.getUTCMinutes();
      const d   = `${bst.getUTCFullYear()}-${String(bst.getUTCMonth()+1).padStart(2,'0')}-${String(bst.getUTCDate()).padStart(2,'0')}`;
      applyState({ date: d, hour: h, minute: m });
      _syncFormValues();
    };
    tick();
    _liveTimer = setInterval(tick, 30000);
    if (toast) showToast(t('liveMode'));
  }

  // Point-at-sky button
  document.getElementById('btn-live')?.addEventListener('click', () => _live.on ? stopLive() : startLive());

  // Time slider
  const slider = document.getElementById('time-slider');
  slider?.addEventListener('input', () => {
    const totalMin = parseInt(slider.value, 10);
    const h = Math.floor(totalMin / 60) % 24;
    const m = totalMin % 60;
    applyState({ hour: h, minute: m });
  });

  // Bortle select
  const bortleSel = document.getElementById('bortle-select');
  bortleSel?.addEventListener('change', () => {
    const v = bortleSel.value;
    applyState({ bortle: v === 'custom' ? 'custom' : parseInt(v, 10) });
  });

  // Custom NELM slider
  document.getElementById('nelm-slider')?.addEventListener('input', e =>
    applyState({ nelm: parseFloat(e.target.value) }));

  // K (extinction) slider
  document.getElementById('k-slider')?.addEventListener('input', e =>
    applyState({ k: parseFloat(e.target.value) }));

  // Moon penalty toggle
  document.getElementById('moon-penalty')?.addEventListener('change', e =>
    applyState({ moonPenaltyEnabled: e.target.checked }));

  // Language toggle (sidebar select + toolbar quick toggle)
  document.getElementById('lang-select')?.addEventListener('change', e => {
    applyState({ lang: e.target.value });
    _syncFormValues();
  });
  document.querySelectorAll('[name="label-lang"]').forEach(r =>
    r.addEventListener('change', () => {
      if (r.checked) {
        applyState({ lang: r.value });
        _syncFormValues();
      }
    }));

  // UI language (syncs header selector, sidebar selector, and chart labels)
  const onUiLangChange = (val) => {
    const ui = val === 'bn' ? 'bn' : 'en';
    setUiLang(ui);
    const headerLang = document.getElementById('header-ui-lang');
    const sidebarLang = document.getElementById('ui-lang');
    if (headerLang) headerLang.value = ui;
    if (sidebarLang) sidebarLang.value = ui;
    applyState({ lang: ui });
    _syncFormValues();
  };
  document.getElementById('ui-lang')?.addEventListener('change', e => onUiLangChange(e.target.value));
  document.getElementById('header-ui-lang')?.addEventListener('change', e => onUiLangChange(e.target.value));

  // Bangla numerals
  document.getElementById('bn-nums')?.addEventListener('change', e =>
    applyState({ bnNums: e.target.checked }));

  // Bangla calendar
  document.getElementById('bn-cal')?.addEventListener('change', e =>
    applyState({ bnCal: e.target.checked }));

  // Chart mode
  document.querySelectorAll('[name="chart-mode"]').forEach(r =>
    r.addEventListener('change', () => { if (_live.on) stopLive(true); applyState({ mode: r.value }); }));

  // Projection
  document.querySelectorAll('[name="projection"]').forEach(r =>
    r.addEventListener('change', () => applyState({ proj: r.value })));

  // Direction
  document.querySelectorAll('[name="direction"]').forEach(r =>
    r.addEventListener('change', () => applyState({ dir: r.value })));

  // FOV slider
  document.getElementById('fov-slider')?.addEventListener('input', e =>
    applyState({ fov: parseInt(e.target.value, 10) }));

  // Constellation selector (Constellation mode)
  document.getElementById('constellation-select')?.addEventListener('change', e =>
    applyState({ conId: e.target.value }));

  // Show below horizon
  document.getElementById('show-below')?.addEventListener('change', e =>
    applyState({ showBelowHorizon: e.target.checked }));

  // Names editor
  document.getElementById('btn-names-editor')?.addEventListener('click', () => openNamesEditor(_state));

  // Share link
  const nightBtn = document.getElementById('btn-night');
  initTheme();
  nightBtn?.setAttribute('aria-pressed', String(getTheme() === 'red'));
  nightBtn?.addEventListener('click', () => {
    const on = getTheme() !== 'red';
    applyTheme(on ? 'red' : getBaseTheme());
    _syncThemeButtons();
    scheduleRender();
  });

  // Dark ⇄ Light (light = black-on-white chart, same look as "Invert for printing")
  document.getElementById('btn-theme')?.addEventListener('click', () => {
    applyTheme(getBaseTheme() === 'dark' ? 'light' : 'dark');   // also leaves Night Vision
    _syncThemeButtons();
    scheduleRender();
  });
  _syncThemeButtons();

  document.getElementById('btn-share')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(window.location.href)
      .then(() => showToast(t('linkCopied')))
      .catch(() => {});
  });

  // Compare mode
  document.getElementById('btn-compare')?.addEventListener('click', () =>
    applyState({ compareMode: !_state.compareMode }));

  // Sidebar toggle
  const sidebar = document.getElementById('sidebar');
  const sidebarButton = document.getElementById('btn-sidebar');
  const sidebarBackdrop = document.getElementById('sidebar-backdrop');
  const setSidebarOpen = (open) => {
    sidebar?.classList.toggle('open', open);
    sidebarButton?.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('sidebar-open', open);
    setTimeout(resizeCanvas, 220);
  };
  sidebarButton?.addEventListener('click', () => {
    setSidebarOpen(!sidebar?.classList.contains('open'));
  });
  sidebarBackdrop?.addEventListener('click', () => setSidebarOpen(false));
  document.getElementById('header-observation')?.addEventListener('click', () => {
    setSidebarOpen(true);
    document.getElementById('sec-datetime-h')?.scrollIntoView({ block: 'nearest' });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setSidebarOpen(false);
  });

  // Panel section toggles (accordion)
  document.querySelectorAll('.panel-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      target?.classList.toggle('collapsed');
      btn.setAttribute('aria-expanded', !target?.classList.contains('collapsed'));
    });
  });
}

// ─── Live pointing start/stop ────────────────────────────────────────────────
async function startLive() {
  if (!sensorsSupported()) { showToast(t('sensorUnsupported')); return; }
  if (!(await requestSensorPermission())) { showToast(t('sensorDenied')); return; }
  _live.on = true; _live.prevFov = _state.fov;
  _zoom = 1; _panX = 0; _panY = 0;
  const zl = document.getElementById('zoom-level'); if (zl) zl.textContent = '100%';
  if (_state.fov > 80 || _state.fov < 30) _state = { ..._state, fov: 60 };   // comfortable default
  window.__startClock?.(false);                      // real-time sky
  document.body.classList.add('live-on');
  _syncLiveButton(); _syncFormValues();
  let got = false;
  startSensors(a => { got = true; _live.az = a.az; _live.alt = a.alt; _live.roll = a.roll; scheduleRender(); });
  setTimeout(() => { if (_live.on && !got) { showToast(t('sensorNoData')); stopLive(true); } }, 3000);
  if (navigator.geolocation && _state.loc !== 'custom') {                    // use real position if allowed
    navigator.geolocation.getCurrentPosition(
      pos => { if (_live.on) applyState({ lat: pos.coords.latitude, lon: pos.coords.longitude, loc: 'custom' }); },
      () => {}, { timeout: 5000, maximumAge: 600000 });
  }
  setTimeout(resizeCanvas, 0);
  if (got || true) showToast(t('livePointOn'), 4000);
}

function stopLive(silent) {
  stopSensors();
  _live.on = false;
  document.body.classList.remove('live-on');
  _syncLiveButton(); _syncConditionalUI();
  setTimeout(resizeCanvas, 0);
  if (!silent) showToast(t('livePointOff'));
}

function _syncLiveButton() {
  const b = document.getElementById('btn-live');
  b?.setAttribute('aria-pressed', String(_live.on));
  const l = document.getElementById('btn-live-label');
  if (l) { l.dataset.i18n = _live.on ? 'liveStop' : 'livePoint'; l.textContent = t(l.dataset.i18n); }
}

function _syncThemeButtons() {
  const night = getTheme() === 'red', light = getBaseTheme() === 'light';
  document.getElementById('btn-night')?.setAttribute('aria-pressed', String(night));
  const b = document.getElementById('btn-theme');
  if (b) {
    b.setAttribute('aria-pressed', String(light && !night));
    b.dataset.state = night ? 'night' : (light ? 'light' : 'dark');
    const label = t(light ? 'themeToDark' : 'themeToLight');
    b.setAttribute('aria-label', label); b.title = label;
  }
}

// ─── Zoom / Pan (canvas interaction) ─────────────────────────────────────────
let _zoom = 1, _panX = 0, _panY = 0;
let _dragStart = null, _touchDist = null, _didDrag = false;

function setZoom(newZoom) {
  _zoom = Math.max(0.5, Math.min(10, newZoom));
  if (_zoom === 1 && Math.abs(_panX) < 1 && Math.abs(_panY) < 1) {
    _panX = 0; _panY = 0;
  }
  const el = document.getElementById('zoom-level');
  if (el) el.textContent = `${Math.round(_zoom * 100)}%`;
  scheduleRender();
}

function resetZoom() {
  _panX = 0;
  _panY = 0;
  setZoom(1);
}

function wireCanvasInteraction() {
  // Zoom buttons
  document.getElementById('btn-zoom-in')?.addEventListener('click', () => setZoom(_zoom * 1.25));
  document.getElementById('btn-zoom-out')?.addEventListener('click', () => setZoom(_zoom / 1.25));
  document.getElementById('btn-zoom-reset')?.addEventListener('click', resetZoom);

  // Mouse wheel zoom
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom(_zoom * factor);
  }, { passive: false });

  // Click / tap for info card (ignore if user dragged)
  canvas.addEventListener('click', e => {
    if (_didDrag) { _didDrag = false; return; }
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top)  * scaleY;
    _handleCanvasTap(x, y);
  });

  // Drag to pan
  canvas.addEventListener('mousedown', e => {
    _didDrag = false;
    _dragStart = { x: e.clientX - _panX, y: e.clientY - _panY, sx: e.clientX, sy: e.clientY };
  });
  window.addEventListener('mousemove', e => {
    if (!_dragStart) return;
    if (Math.hypot(e.clientX - _dragStart.sx, e.clientY - _dragStart.sy) > 4) _didDrag = true;
    const dpr = window.devicePixelRatio || 1;
    _panX = (e.clientX - _dragStart.x) * dpr;
    _panY = (e.clientY - _dragStart.y) * dpr;
    scheduleRender();
  });
  window.addEventListener('mouseup', () => { _dragStart = null; });

  // Pinch zoom (touch)
  canvas.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      _touchDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
    }
  }, { passive: true });
  canvas.addEventListener('touchmove', e => {
    if (e.touches.length === 2 && _touchDist) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      setZoom(_zoom * (dist / _touchDist));
      _touchDist = dist;
    }
  }, { passive: true });
  canvas.addEventListener('touchend', () => { _touchDist = null; }, { passive: true });
}

function _handleCanvasTap(rawX, rawY) {
  if (!_state) return;
  const size = { w: canvas.width, h: canvas.height };
  const cx0 = size.w / 2, cy0 = size.h / 2;
  // Invert zoom & pan
  const x = (rawX - cx0 - _panX) / _zoom + cx0;
  const y = (rawY - cy0 - _panY) / _zoom + cy0;

  const { year, month, day } = parseDate(_state.date);
  const utcDate = bstToUtc(year, month, day, _state.hour, _state.minute, 0);
  const jd  = dateToJD(utcDate);
  const { lat, lon } = _state;
  const baseNelm = _baseNelm();
  const k = _state.k ?? 0.3;
  const data = { ..._data, planets: _planets };
  const es = _eff();
  const layout = computeLayout(es, size, data, jd, lat, lon);

  const moonPhaseData = moonPhase(jd);
  const moonEq = computeMoonPosition(jd, utcDate, lat, lon);
  const moonAA = raDecToAltAz(moonEq.ra, moonEq.dec, jd, lat, lon);
  const moonPen = _state.moonPenaltyEnabled
    ? calcMoonPenalty(moonPhaseData.fraction, moonAA.alt, 0, 45, moonAA.az, true) : 0;

  const minAlt = _state.showBelowHorizon ? -90 : 0;
  const hitR = (18 * (window.devicePixelRatio || 1)) / _zoom;
  let best = null, bestScore = hitR;

  const consider = (ra, dec, mag, info, bonus = 0, visibleCheck = true) => {
    const ep = precess(ra, dec, jd);
    const aa = raDecToAltAz(ep.ra, ep.dec, jd, lat, lon);
    if (aa.alt < minAlt) return;
    if (visibleCheck && !isVisible(mag, aa.alt, baseNelm, k, moonPen)) return;
    const p = projectPoint(aa.alt, aa.az, layout, es, size);
    if (!p.visible) return;
    const score = Math.hypot(p.x - x, p.y - y) - bonus;
    if (score < bestScore) { bestScore = score; best = { ...info, mag, alt: aa.alt, az: aa.az }; }
  };

  for (const st of [...(_data.stars || []), ...(_data.faintStars || [])]) {
    consider(st[1], st[2], st[3],
      { name: st[5] || st[6] || `HIP ${st[0]}`, category: 'stars', con: st[7],
        hipId: st[0], bayer: st[6], ra: st[1], dec: st[2], bv: st[4] });
  }
  for (const m of (_data.messier || [])) {
    consider(m[1], m[2], m[3], { name: m[5] || m[0], category: 'misc', dsoId: m[0], dsoType: m[4], ra: m[1], dec: m[2] }, 3);
  }
  for (const pl of _planets) {
    // Planet positions are already of-date: compute alt/az directly
    const aa = raDecToAltAz(pl.ra, pl.dec, jd, lat, lon);
    if (aa.alt < minAlt || pl.mag > effectiveLimit(baseNelm, aa.alt, k, moonPen)) continue;
    const p = projectPoint(aa.alt, aa.az, layout, es, size);
    if (!p.visible) continue;
    const score = Math.hypot(p.x - x, p.y - y) - 6;
    if (score < bestScore) {
      bestScore = score;
      best = { name: pl.name, category: 'planets', mag: pl.mag, alt: aa.alt, az: aa.az, ra: pl.ra, dec: pl.dec };
    }
  }
  if (moonAA.alt >= minAlt) {
    const p = projectPoint(moonAA.alt, moonAA.az, layout, es, size);
    const score = Math.hypot(p.x - x, p.y - y) - 8;
    if (p.visible && score < bestScore) {
      bestScore = score;
      best = { name: 'Moon', category: 'misc', mag: -12.7, alt: moonAA.alt, az: moonAA.az, ra: moonRa, dec: moonDec };
    }
  }

  if (best) {
    showInfoCard(best, _state, { k, moonPen, jd, constellations: _data.constellations });
  } else {
    document.getElementById('info-card')?.style.setProperty('display', 'none');
  }
}

function _openSearchHitInfo(hit) {
  if (!hit || !_state) return;
  const { year, month, day } = parseDate(_state.date);
  const utcDate = bstToUtc(year, month, day, _state.hour, _state.minute, 0);
  const jd = dateToJD(utcDate);
  const { lat, lon } = _state;
  const k = _state.k ?? 0.3;
  const moonPhaseData = moonPhase(jd);
  const moonEq = computeMoonPosition(jd, utcDate, lat, lon);
  const moonAA = raDecToAltAz(moonEq.ra, moonEq.dec, jd, lat, lon);
  const moonPen = _state.moonPenaltyEnabled
    ? calcMoonPenalty(moonPhaseData.fraction, moonAA.alt, 0, 45, moonAA.az, true) : 0;
  const computed = { k, moonPen, jd, constellations: _data.constellations };

  if (hit.type === 'star' && hit.obj) {
    const st = hit.obj;
    const ep = precess(st[1], st[2], jd);
    const aa = raDecToAltAz(ep.ra, ep.dec, jd, lat, lon);
    showInfoCard({
      name: st[5] || st[6] || `HIP ${st[0]}`,
      category: 'stars',
      con: st[7],
      hipId: st[0],
      bayer: st[6],
      ra: st[1],
      dec: st[2],
      bv: st[4],
      mag: st[3],
      alt: aa.alt,
      az: aa.az,
    }, _state, computed);
  } else if (hit.type === 'constellation' && hit.obj) {
    const c = hit.obj;
    const ep = precess(c.ra, c.dec, jd);
    const aa = raDecToAltAz(ep.ra, ep.dec, jd, lat, lon);
    showInfoCard({
      name: c.name,
      category: 'constellations',
      conId: c.id,
      ra: c.ra,
      dec: c.dec,
      alt: aa.alt,
      az: aa.az,
    }, _state, computed);
  } else if (hit.type === 'planet' && hit.obj) {
    const pl = hit.obj;
    const aa = raDecToAltAz(pl.ra, pl.dec, jd, lat, lon);
    showInfoCard({
      name: pl.name,
      category: 'planets',
      mag: pl.mag,
      ra: pl.ra,
      dec: pl.dec,
      alt: aa.alt,
      az: aa.az,
    }, _state, computed);
  } else if (hit.type === 'dso' && hit.obj) {
    const m = hit.obj;
    const ep = precess(m[1], m[2], jd);
    const aa = raDecToAltAz(ep.ra, ep.dec, jd, lat, lon);
    showInfoCard({
      name: m[5] || m[0],
      category: 'misc',
      dsoId: m[0],
      dsoType: m[4],
      mag: m[3],
      ra: m[1],
      dec: m[2],
      alt: aa.alt,
      az: aa.az,
    }, _state, computed);
  } else if (hit.type === 'moon') {
    showInfoCard({
      name: 'Moon',
      category: 'misc',
      mag: -12.7,
      ra: moonEq.ra,
      dec: moonEq.dec,
      alt: moonAA.alt,
      az: moonAA.az,
    }, _state, computed);
  } else if (hit.type === 'sun') {
    const sunPos = sunPosition(jd);
    const sunAA = raDecToAltAz(sunPos.ra, sunPos.dec, jd, lat, lon);
    showInfoCard({
      name: 'Sun',
      category: 'misc',
      mag: -26.7,
      ra: sunPos.ra,
      dec: sunPos.dec,
      alt: sunAA.alt,
      az: sunAA.az,
    }, _state, computed);
  }
}

// ─── Form ⇄ state synchronisation ─────────────────────────────────────────────
function _setVal(id, v) { const el = document.getElementById(id); if (el && v != null) el.value = String(v); }
function _setChecked(id, v) { const el = document.getElementById(id); if (el) el.checked = !!v; }
function _setRadio(name, v) {
  document.querySelectorAll(`[name="${name}"]`).forEach(r => { r.checked = r.value === String(v); });
}
let _conSelectLang = null;

function _populateConstellationSelect() {
  const sel = document.getElementById('constellation-select');
  if (!sel || !_data.constellations.length) return;
  if (_conSelectLang === _state.lang && sel.options.length) return;
  _conSelectLang = _state.lang;
  const items = _data.constellations.map(c => {
    const [a, b] = getLabel(_state.lang, c.name, 'constellations', c.id);
    const enLabel = (c.id === 'CIR' ? 'Circinus' : c.id === 'PYX' ? 'Pyxis' : c.name);
    const primary = _state.lang === 'en' ? enLabel : a;
    const secondary = _state.lang === 'both' && b ? enLabel : (b && b !== primary ? b : '');
    return { id: c.id, text: secondary ? `${primary} · ${secondary}` : primary, sort: enLabel };
  }).sort((x, y) => x.sort.localeCompare(y.sort));
  sel.innerHTML = items.map(i => `<option value="${i.id}">${i.text}</option>`).join('');
}

/** Show/hide controls that only apply in some states. */
function _syncConditionalUI() {
  const s = _state;
  if (!s) return;
  const toggle = (id, show) => document.getElementById(id)?.classList.toggle('hidden', !show);
  toggle('custom-nelm', s.bortle === 'custom');
  toggle('directional-controls', s.mode === 'directional' || _live.on);
  document.querySelector('#directional-controls .btn-group')?.classList.toggle('hidden', _live.on);
  toggle('constellation-controls', s.mode === 'constellation');
  toggle('custom-latlon', s.loc === 'custom');
}

function _syncFormValues() {
  const s = _state;
  if (!s) return;
  const pad = n => String(n).padStart(2, '0');
  _syncStatusReadout();
  _populateConstellationSelect();

  _setVal('location-select', s.loc);
  _setVal('input-lat', s.lat);
  _setVal('input-lon', s.lon);
  _setVal('input-date', s.date);
  _setVal('input-time', `${pad(s.hour)}:${pad(s.minute)}`);
  _setVal('time-slider', s.hour * 60 + s.minute);

  _setVal('bortle-select', s.bortle);
  const nelmVal = s.nelm ?? bortleNelm(s.bortle === 'custom' ? 5 : s.bortle);
  _setVal('nelm-slider', nelmVal);
  const no = document.getElementById('nelm-output'); if (no) no.textContent = Number(nelmVal).toFixed(1);
  const kv = s.k ?? 0.3;
  _setVal('k-slider', kv);
  const ko = document.getElementById('k-output'); if (ko) ko.textContent = Number(kv).toFixed(2);
  _setChecked('moon-penalty', s.moonPenaltyEnabled);

  _setVal('lang-select', s.lang);
  _setRadio('label-lang', s.lang);
  _setChecked('bn-nums', s.bnNums);
  _setChecked('bn-cal', s.bnCal);

  _setRadio('chart-mode', s.mode);
  _setRadio('projection', s.proj);
  _setRadio('direction', s.dir);
  _setVal('fov-slider', s.fov);
  const fo = document.getElementById('fov-output'); if (fo) fo.textContent = `${s.fov}°`;
  _setChecked('show-below', s.showBelowHorizon);
  _setVal('constellation-select', s.conId);

  _syncConditionalUI();
}

// ─── Service Worker update toast ──────────────────────────────────────────────
function listenForSWUpdates() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.ready.then(reg => {
    reg.addEventListener('updatefound', () => {
      const newWorker = reg.installing;
      newWorker.addEventListener('statechange', () => {
        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
          showToast(t('newVersionAvailable'), 10000, {
            label: t('reload'),
            fn: () => window.location.reload(),
          });
        }
      });
    });
  });
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
async function boot() {
  // 1. Parse URL state
  _state = parseHash(window.location.hash);

  // 2. Load i18n and names in parallel
  await Promise.all([
    loadI18n(BASE),
    loadNames(BASE),
  ]);

  // 3. Set initial UI language (sync with hash lang if 'bn')
  const initUi = _state.lang === 'bn' ? 'bn' : 'en';
  setUiLang(initUi);
  const headerLang = document.getElementById('header-ui-lang');
  const sidebarLang = document.getElementById('ui-lang');
  if (headerLang) headerLang.value = initUi;
  if (sidebarLang) sidebarLang.value = initUi;

  // 4. Load data
  await loadData();

  // 5. Populate selects
  populateBortleSelect();

  // 6. Wire up controls
  wireControls();
  wireCanvasInteraction();

  // 7. Layer toggles
  setupLayerToggles(_state, (newState) => { _state = newState; pushHash(_state); scheduleRender(); });

  // 8. Search
  setupSearch(_data, () => _state, (hit) => { _highlighted = hit; scheduleRender(); }, _openSearchHitInfo);

  // 9. Export panel
  setupExportPanel(_state, _data, _data.locations);

  // 10. Sync form values from state
  _syncFormValues();

  // 11. Resize and first render
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  // 12. SW update listener
  listenForSWUpdates();

  // 13. Register service worker (relative path for sub-path hosting)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .catch(e => console.warn('SW registration failed:', e));
  }

  // 14. Hash change listener
  window.addEventListener('hashchange', () => {
    _state = parseHash(window.location.hash);
    _syncFormValues();
    scheduleRender();
  });

  scheduleRender();
}

boot().catch(console.error);
