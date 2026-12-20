// ============================================================
// Rapporto Cantiere PRO v2.7.1 — Logica applicativa
// Copyright (c) 2026 Lazzaro Serva - Centola
// Via Tasso, 28 – 84051 CENTOLA (SA) – Italia
// http://www.graficaesiti.it/
// Tutti i diritti riservati – All rights reserved.
// ============================================================

const APP_VERSION = '2.7.1';
const DB_NAME = 'rapportoCantiereDB';
const DB_VERSION = 1;
const STORES = ['cantieri', 'operatori', 'attrezzature', 'listino', 'rapporti'];

let db = null;

// ── Utility ──
function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}
function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// Immagini: solo data URL di tipo image/* (le foto vengono dal dispositivo ma anche da backup importati)
function safeImg(src) {
  return /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=]*$/i.test(String(src || '')) ? src : '';
}
function fmtEuro(n) { return '€ ' + (Number(n) || 0).toFixed(2).replace('.', ','); }
function fmtDataIt(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
function todayIso() { return new Date().toISOString().slice(0, 10); }

// ============================================================
// LICENZA — Gate di accesso con chiavi di attivazione (server-side)
// ============================================================
// La verifica della chiave e la lista delle licenze vivono nel Worker
// Cloudflare (mai più chiavi/hash nel codice della PWA). Il client:
//  1) alla prima attivazione, invia la chiave e l'id casuale del dispositivo
//     al Worker (solo in quel momento, richiede connessione) e riceve un
//     token di sessione + i dati dell'intestatario; ogni chiave può essere
//     attiva su un numero massimo di dispositivi (contatore «N su M»);
//  2) salva token e dati in localStorage, per funzionare offline;
//  3) quando c'è connessione, rivalida periodicamente il token in
//     background (nessuna interruzione per chi sta lavorando);
//  4) se il Worker segnala che la licenza non è più valida (scaduta,
//     revocata), lo mostra al prossimo avvio dell'app, non a metà lavoro.
// Worker unico: la PWA, le API di licenza e il pannello /admin sono sulla STESSA
// origine, quindi le chiamate usano percorsi relativi (nessun CORS, CSP connect-src 'self').
const API_BASE = '';
const LICENSE_SESSION_KEY = 'rc_license_session_v2'; // sessione: token + dati licenza (mai nei backup JSON)
const DEVICE_ID_KEY = 'rc_device_id_v1';             // C17: id del dispositivo, chiave separata, mai nei backup
const LICENSE_REVALIDATE_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;      // rivalidazione in background: max 1 volta ogni 6 ore
const LICENSE_FORCE_CHECK_AFTER_MS = 7 * 24 * 60 * 60 * 1000;       // C14: all'avvio, verifica forzata se l'ultimo controllo è più vecchio di 7 giorni
const LICENSE_OFFLINE_GRACE_DAYS = 14;                              // C14: tolleranza offline oltre la scadenza, poi gate
const LICENSE_START_CHECK_TIMEOUT_MS = 8000;
// Solo questi motivi invalidano la sessione. Errori transitori (server_error, bad_request,
// locked, rete assente…) NON bloccano mai l'app: si riprova più tardi.
const INVALIDATING_REASONS = ['revoked', 'expired', 'not_found', 'invalid_token', 'device_removed', 'not_yet_active'];

function normalizeKey(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

function getDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      id = uuid();
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) id = 'dev-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch { return ''; }
}

function getLicenseSession() {
  try { return JSON.parse(localStorage.getItem(LICENSE_SESSION_KEY)); } catch { return null; }
}
function writeLicenseSession(s) { localStorage.setItem(LICENSE_SESSION_KEY, JSON.stringify(s)); }
function saveLicenseSession(token, license, opts) {
  const prev = getLicenseSession();
  const now = Date.now();
  // lastOpen: ultimo momento in cui l'app è stata aperta (serve a notare un orologio portato indietro)
  const lastOpen = opts && opts.resetClock ? now : Math.max((prev && prev.lastOpen) || 0, now);
  writeLicenseSession({ token, license, lastCheck: now, pendingInvalid: false, lastOpen });
}
function clearLicenseSession() { localStorage.removeItem(LICENSE_SESSION_KEY); }
function markSessionInvalid(reason) {
  const s = getLicenseSession();
  if (!s) return;
  s.pendingInvalid = true;
  s.invalidReason = reason;
  writeLicenseSession(s);
}
function touchLastOpen(reset) {
  const s = getLicenseSession();
  if (!s) return;
  s.lastOpen = reset ? Date.now() : Math.max(s.lastOpen || 0, Date.now());
  writeLicenseSession(s);
}

// Giorni di scadenza trascorsi (>0 = scaduta da N giorni, <=0 = ancora valida)
function licenseExpiredDays(l) {
  if (!l || !l.fine) return 0;
  return Math.floor((Date.parse(todayIso() + 'T00:00:00Z') - Date.parse(l.fine + 'T00:00:00Z')) / 86400000);
}

// C14 — Valutazione all'avvio (durante lo splash): decide se entrare o mostrare il gate.
//  • sessione assente o segnalata non valida → gate (salvo rinnovo nel frattempo: si riprova online)
//  • licenza scaduta, ultimo controllo > 7 giorni o orologio indietro → verifica forzata online
//  • senza rete: si entra solo entro 14 giorni dalla scadenza e con orologio coerente
async function evaluateLicenseAtStart() {
  let s = getLicenseSession();
  if (!s || !s.token) return { ok: false, reason: null };
  if (s.pendingInvalid) {
    // Una licenza scaduta/non ancora attiva può essere stata rinnovata nel frattempo: un solo tentativo online
    const retriable = s.invalidReason === 'expired' || s.invalidReason === 'not_yet_active';
    if (!(retriable && navigator.onLine)) return { ok: false, reason: s.invalidReason };
    const r = await revalidateLicense({ force: true, silent: true, timeoutMs: LICENSE_START_CHECK_TIMEOUT_MS, ignoreInvalidFlag: true });
    s = getLicenseSession();
    if (r !== 'ok') return { ok: false, reason: (s && s.invalidReason) || 'expired' };
    touchLastOpen(true);
    return { ok: true };
  }
  const l = s.license || {};
  const now = Date.now();
  const clockSuspect = !!(s.lastOpen && now < s.lastOpen - 24 * 60 * 60 * 1000);
  const stale = !s.lastCheck || (now - s.lastCheck) > LICENSE_FORCE_CHECK_AFTER_MS;
  const needCheck = licenseExpiredDays(l) > 0 || stale || clockSuspect;
  let verified = false;
  if (needCheck && navigator.onLine) {
    const r = await revalidateLicense({ force: true, silent: true, timeoutMs: LICENSE_START_CHECK_TIMEOUT_MS });
    if (r === 'invalid') { const s2 = getLicenseSession(); return { ok: false, reason: s2 && s2.invalidReason }; }
    verified = (r === 'ok');
  }
  if (!verified) {
    const cur = getLicenseSession();
    if (licenseExpiredDays((cur && cur.license) || l) > LICENSE_OFFLINE_GRACE_DAYS) return { ok: false, reason: 'expired' };
    if (clockSuspect) return { ok: false, reason: 'clock' };
  }
  touchLastOpen(verified);
  return { ok: true };
}

function formatLockRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min} min ${sec}s` : `${sec}s`;
}

function showGateMsg(text, isError) {
  const el = document.getElementById('gateMsg');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('gate-msg-error', !!isError);
}

let gateLockTimer = null;
function showGateLocked(remainingMs) {
  const btn = document.getElementById('gateSubmitBtn');
  const input = document.getElementById('gateKeyInput');
  clearTimeout(gateLockTimer);
  if (remainingMs > 0) {
    btn.disabled = true;
    input.disabled = true;
    showGateMsg(`Troppi tentativi errati. Riprova tra ${formatLockRemaining(remainingMs)}.`, true);
    gateLockTimer = setTimeout(() => showGateLocked(remainingMs - 1000), 1000);
  } else {
    btn.disabled = false;
    input.disabled = false;
    showGateMsg('', false);
  }
}

function reasonToMessage(reason, extra) {
  switch (reason) {
    case 'not_found': return 'Chiave non valida.';
    case 'revoked': return 'Questa chiave è stata revocata. Contatta l\'amministratore.';
    case 'not_yet_active': return `Questa chiave non è ancora attiva${extra && extra.inizio ? ` (dal ${fmtDataIt(extra.inizio)})` : ''}.`;
    case 'expired': return `Questa chiave è scaduta${extra && extra.fine ? ` il ${fmtDataIt(extra.fine)}` : ''}. Contatta l'amministratore per il rinnovo.`;
    case 'device_limit': {
      const d = extra && extra.devices;
      return `Questa chiave è già attiva sul numero massimo di dispositivi${d ? ` (${d.n} su ${d.max})` : ''}. Chiedi all'amministratore di liberarne uno.`;
    }
    case 'device_removed':
    case 'invalid_token': return 'Questo dispositivo è stato disattivato o la sessione non è più valida. Inserisci di nuovo la chiave di attivazione.';
    case 'clock': return 'La data e l\'ora del dispositivo sembrano sbagliate (indietro). Correggile e riapri l\'app con la connessione attiva.';
    case 'bad_request': return 'Inserisci una chiave di attivazione.';
    default: return 'Impossibile verificare la chiave. Riprova.';
  }
}

async function handleGateSubmit(ev) {
  ev.preventDefault();
  const raw = document.getElementById('gateKeyInput').value;
  const key = normalizeKey(raw);
  if (!key) { showGateMsg('Inserisci una chiave di attivazione.', true); return; }

  if (!navigator.onLine) {
    document.getElementById('gateOfflineMsg').classList.remove('hidden');
    return;
  }
  document.getElementById('gateOfflineMsg').classList.add('hidden');

  const btn = document.getElementById('gateSubmitBtn');
  btn.disabled = true;
  showGateMsg('Verifica in corso…', false);

  let data;
  try {
    const res = await fetch(`${API_BASE}/api/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ key, deviceId: getDeviceId() })
    });
    data = await res.json();
  } catch (e) {
    btn.disabled = false;
    showGateMsg('Connessione al server non riuscita. Controlla la rete e riprova.', true);
    return;
  }

  if (!data.ok) {
    if (data.reason === 'locked') {
      showGateLocked(data.remainingMs || 0);
      return;
    }
    showGateMsg(
      reasonToMessage(data.reason, data) + (typeof data.attemptsLeft === 'number' ? ` Tentativi rimasti: ${data.attemptsLeft}.` : ''),
      true
    );
    btn.disabled = false;
    return;
  }

  saveLicenseSession(data.token, data.license, { resetClock: true });
  unlockApp();
}

// Rivalidazione: restituisce 'ok' | 'invalid' | 'error' | 'offline' | 'skipped' | 'none'.
// Solo un esito 'invalid' (motivi in INVALIDATING_REASONS) segna la sessione come non valida,
// e comunque solo per il prossimo avvio: mai a metà lavoro. Errori transitori: nessun effetto.
async function revalidateLicense(opts) {
  const o = opts || {};
  const s = getLicenseSession();
  if (!s || !s.token) return 'none';
  if (s.pendingInvalid && !o.ignoreInvalidFlag) return 'none';
  if (!navigator.onLine) return 'offline';
  if (!o.force && s.lastCheck && (Date.now() - s.lastCheck) < LICENSE_REVALIDATE_MIN_INTERVAL_MS) return 'skipped';

  let data;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl && o.timeoutMs ? setTimeout(() => ctrl.abort(), o.timeoutMs) : null;
  try {
    const res = await fetch(`${API_BASE}/api/revalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ token: s.token, deviceId: getDeviceId() }),
      signal: ctrl ? ctrl.signal : undefined
    });
    data = await res.json();
  } catch (e) {
    return 'error'; // offline o server irraggiungibile: si riprova più avanti, nessun allarme
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (data && data.ok) {
    saveLicenseSession(s.token, data.license);
    updateLicenseInfoUI();
    checkLicenseExpiryNotice();
    return 'ok';
  }
  if (data && INVALIDATING_REASONS.includes(data.reason)) {
    markSessionInvalid(data.reason);
    if (!o.silent) showToast('La licenza non è più valida: ' + reasonToMessage(data.reason, data));
    return 'invalid';
  }
  return 'error';
}

// Compatibilità con le chiamate esistenti (avvio, ritorno online, timer orario, pulsante «Verifica adesso»).
async function revalidateLicenseInBackground(force) {
  const r = await revalidateLicense({ force: !!force, silent: !force });
  if (force) {
    if (r === 'ok') showToast('Licenza verificata: dati aggiornati.');
    else if (r === 'offline' || r === 'error') showToast('Impossibile contattare il server: riprova con la connessione attiva.');
  }
  return r;
}

function updateLicenseInfoUI() {
  const s = getLicenseSession();
  const l = s && s.license;
  const rsChip = document.getElementById('licenseRagioneSocialeChip');
  const refChip = document.getElementById('licenseReferenteChip');
  const expChip = document.getElementById('licenseExpiryChip');
  const lastChip = document.getElementById('licenseLastCheckChip');
  const devChip = document.getElementById('licenseDevicesChip');
  if (rsChip) rsChip.textContent = l ? (l.ragioneSociale || '—') : '—';
  if (refChip) refChip.textContent = l ? (l.referente || '—') : '—';
  if (expChip) expChip.textContent = l ? fmtDataIt(l.fine) : '—';
  if (lastChip) lastChip.textContent = s && s.lastCheck ? new Date(s.lastCheck).toLocaleString('it-IT') : '—';
  if (devChip) devChip.textContent = l && l.devices ? `${l.devices.n} su ${l.devices.max}` : '—';
}

// Intestazione da inserire nei documenti/PDF esportati, con i dati
// dell'intestatario della licenza (letti SOLO dalla sessione, mai dai backup).
function getLicenseHeaderLine() {
  const s = getLicenseSession();
  const l = s && s.license;
  if (!l) return '';
  const parti = [l.ragioneSociale, l.referente].filter(Boolean);
  return parti.length ? `Licenza intestata a: ${parti.join(' — ')}` : '';
}

function unlockApp() {
  document.getElementById('licenseGate').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  startApp();
}

function showGate(message) {
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('licenseGate').classList.remove('hidden');
  document.getElementById('gateOfflineMsg').classList.add('hidden');
  const input = document.getElementById('gateKeyInput');
  input.value = '';
  showGateMsg(message || '', !!message);
  input.disabled = false;
  document.getElementById('gateSubmitBtn').disabled = false;
  input.focus();
}

document.getElementById('gateForm').addEventListener('submit', handleGateSubmit);
document.getElementById('btnChangeLicense')?.addEventListener('click', () => {
  clearLicenseSession();
  window.location.reload();
});
document.getElementById('btnForceLicenseUpdate')?.addEventListener('click', () => revalidateLicenseInBackground(true));

// Rivalidazione automatica: al ritorno online e periodicamente mentre l'app
// resta aperta (non invasiva: se offline non fa nulla e riprova più tardi).
window.addEventListener('online', () => revalidateLicenseInBackground(false));
setInterval(() => revalidateLicenseInBackground(false), 60 * 60 * 1000); // ogni ora, se online

let toastTimer = null;
function showToast(msg, ms) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2200);
}

// ============================================================
// NOTICE — banner discreti, impilabili, con un solo promemoria al giorno
// (licenza in scadenza, rapporto del giorno non ancora compilato, ecc.)
// ============================================================
function isNoticeDismissedToday(id) {
  return localStorage.getItem('rc_notice_dismissed_' + id) === todayIso();
}
function dismissNoticeToday(id) {
  localStorage.setItem('rc_notice_dismissed_' + id, todayIso());
  const el = document.getElementById('notice-' + id);
  if (el) el.remove();
}
function showNotice(id, html, kind) {
  if (isNoticeDismissedToday(id)) return;
  if (document.getElementById('notice-' + id)) return; // già mostrata in questa sessione
  const bar = document.createElement('div');
  bar.className = 'notice-bar notice-' + (kind || 'info');
  bar.id = 'notice-' + id;
  bar.innerHTML = `<span class="notice-text">${html}</span><button class="notice-close" aria-label="Chiudi">✕</button>`;
  bar.querySelector('.notice-close').addEventListener('click', () => dismissNoticeToday(id));
  document.getElementById('noticesStack').appendChild(bar);
}
function clearNotice(id) {
  const el = document.getElementById('notice-' + id);
  if (el) el.remove();
}

// Licenza in scadenza entro 30 giorni: avviso discreto, richiudibile,
// che ricompare al massimo una volta al giorno finché non viene rinnovata.
function checkLicenseExpiryNotice() {
  const s = getLicenseSession();
  const l = s && s.license;
  if (!l || !l.fine) { clearNotice('license-expiry'); return; }
  const oggi = new Date(todayIso() + 'T00:00:00');
  const fine = new Date(l.fine + 'T00:00:00');
  const giorni = Math.round((fine - oggi) / 86400000);
  if (giorni >= 0 && giorni <= 30) {
    const quando = giorni === 0 ? 'oggi' : (giorni === 1 ? 'domani' : `tra ${giorni} giorni`);
    showNotice('license-expiry', `🔑 La licenza scade il <strong>${fmtDataIt(l.fine)}</strong> (${quando}) — contatta l'amministratore per il rinnovo.`, 'warning');
  } else {
    clearNotice('license-expiry');
  }
}

// Nessun rapporto compilato oggi per il cantiere attivo: promemoria
// discreto, solo dal primo pomeriggio in poi per non essere invadente.
function checkRapportoOdiernoNotice() {
  clearNotice('rapporto-oggi');
  if (!state.activeCantiereId || !state.rapporti) return;
  if (new Date().getHours() < 14) return;
  const oggi = todayIso();
  const compilato = state.rapporti.some(r => r.cantiereId === state.activeCantiereId && r.data === oggi);
  if (compilato) return;
  const c = state.cantieri.find(x => x.id === state.activeCantiereId);
  const nome = c ? c.nome : 'il cantiere attivo';
  showNotice('rapporto-oggi', `📋 Non hai ancora compilato il rapporto di oggi per <strong>${esc(nome)}</strong>.`, 'info');
}

// ── IndexedDB wrapper ──
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const _db = req.result;
      STORES.forEach(name => {
        if (!_db.objectStoreNames.contains(name)) _db.createObjectStore(name, { keyPath: 'id' });
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function dbGetAll(store) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
function dbPut(store, obj) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(obj);
    tx.oncomplete = () => resolve(obj);
    tx.onerror = () => reject(tx.error);
  });
}
function dbDelete(store, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ── Stato applicativo (specchio in memoria di IndexedDB) ──
let state = {
  cantieri: [], operatori: [], attrezzature: [], listino: [], rapporti: [],
  activeCantiereId: null, currentView: 'cantieri', currentAnagraficaTab: 'operatori'
};

async function loadAllData() {
  const [cantieri, operatori, attrezzature, listino, rapporti] = await Promise.all(STORES.map(dbGetAll));
  state.cantieri = cantieri; state.operatori = operatori; state.attrezzature = attrezzature;
  state.listino = listino; state.rapporti = rapporti;
}

// ============================================================
// NAVIGAZIONE
// ============================================================
function switchView(viewName) {
  state.currentView = viewName;
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById('view-' + viewName).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === viewName));

  const fab = document.getElementById('fabAdd');
  fab.classList.toggle('hidden', !['cantieri', 'rapporti', 'anagrafiche'].includes(viewName));

  if (viewName === 'cantieri') renderCantieri();
  if (viewName === 'rapporti') renderRapportiView();
  if (viewName === 'anagrafiche') renderAnagrafiche();
  if (viewName === 'riepilogo') renderRiepilogo();
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

document.getElementById('fabAdd').addEventListener('click', () => {
  if (state.currentView === 'cantieri') openModalCantiere();
  else if (state.currentView === 'rapporti') openModalRapporto();
  else if (state.currentView === 'anagrafiche') openModalAnagrafica(state.currentAnagraficaTab);
});

// Chiusura modali generica
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.close === 'modalAnagrafica') anagraficaFromRapporto = false;
    closeModal(btn.dataset.close);
  });
});
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

function updateActiveBadge() {
  const badge = document.getElementById('activeCantiereBadge');
  const c = state.cantieri.find(x => x.id === state.activeCantiereId);
  badge.textContent = c ? c.nome : 'Nessun cantiere';
  checkRapportoOdiernoNotice();
}

// ============================================================
// VIEW: CANTIERI
// ============================================================
function renderCantieri() {
  const wrap = document.getElementById('cantieriList');
  if (!state.cantieri.length) {
    wrap.innerHTML = `<div class="empty-state"><span class="es-icon">🏗️</span>Nessun cantiere. Tocca ＋ per crearne uno.</div>`;
    return;
  }
  wrap.innerHTML = state.cantieri.map(c => {
    const isActive = c.id === state.activeCantiereId;
    const nRapporti = state.rapporti.filter(r => r.cantiereId === c.id).length;
    return `
    <div class="card ${isActive ? 'active-cantiere' : ''}" data-id="${esc(c.id)}">
      <div class="card-row">
        <div>
          <div class="card-title">${esc(c.nome)} ${isActive ? '<span class="chip total">ATTIVO</span>' : ''}</div>
          <div class="card-sub">${esc(c.indirizzo || 'Indirizzo non specificato')}</div>
          <div class="card-sub">${nRapporti} rapporti registrati</div>
        </div>
        <div class="card-actions">
          <button class="icon-sm-btn" data-action="edit" data-id="${esc(c.id)}">✏️</button>
          <button class="icon-sm-btn" data-action="del" data-id="${esc(c.id)}">🗑️</button>
        </div>
      </div>
      ${!isActive ? `<button class="btn btn-secondary btn-block" style="margin-top:8px;" data-action="select" data-id="${esc(c.id)}">Seleziona come attivo</button>` : ''}
    </div>`;
  }).join('');

  wrap.querySelectorAll('[data-action="select"]').forEach(b => b.addEventListener('click', () => {
    state.activeCantiereId = b.dataset.id;
    updateActiveBadge(); renderCantieri();
    showToast('Cantiere selezionato');
  }));
  wrap.querySelectorAll('[data-action="edit"]').forEach(b => b.addEventListener('click', () => openModalCantiere(b.dataset.id)));
  wrap.querySelectorAll('[data-action="del"]').forEach(b => b.addEventListener('click', () => {
    confirmAction('Eliminare cantiere?', 'Verranno eliminati anche tutti i rapporti collegati. L\'operazione non è reversibile.', async () => {
      const rapportiCollegati = state.rapporti.filter(r => r.cantiereId === b.dataset.id);
      await Promise.all(rapportiCollegati.map(r => dbDelete('rapporti', r.id)));
      await dbDelete('cantieri', b.dataset.id);
      if (state.activeCantiereId === b.dataset.id) state.activeCantiereId = null;
      await loadAllData(); updateActiveBadge(); renderCantieri();
      showToast('Cantiere eliminato');
    });
  }));
}

function openModalCantiere(id) {
  const c = id ? state.cantieri.find(x => x.id === id) : null;
  document.getElementById('modalCantiereTitle').textContent = c ? 'Modifica cantiere' : 'Nuovo cantiere';
  document.getElementById('cantiereId').value = c ? c.id : '';
  document.getElementById('cantiereNome').value = c ? c.nome : '';
  document.getElementById('cantiereIndirizzo').value = c ? c.indirizzo || '' : '';
  document.getElementById('cantiereCommittente').value = c ? c.committente || '' : '';
  document.getElementById('cantiereImpresa').value = c ? c.impresa || '' : '';
  document.getElementById('cantiereDL').value = c ? c.dl || '' : '';
  document.getElementById('cantiereCSE').value = c ? c.cse || '' : '';
  document.getElementById('cantiereCSP').value = c ? c.csp || '' : '';
  document.getElementById('cantiereCompensoGlobale').value = c ? c.compensoGlobale ?? '' : '';
  document.getElementById('cantiereDurataPrevista').value = c ? c.durataPrevistaGiorni ?? '' : '';
  document.getElementById('cantiereNote').value = c ? c.note || '' : '';
  openModal('modalCantiere');
}
document.getElementById('btnSalvaCantiere').addEventListener('click', async () => {
  const nome = document.getElementById('cantiereNome').value.trim();
  if (!nome) { showToast('Il nome del cantiere è obbligatorio'); return; }
  const id = document.getElementById('cantiereId').value || uuid();
  const existing = state.cantieri.find(c => c.id === id);
  const obj = {
    id, nome,
    indirizzo: document.getElementById('cantiereIndirizzo').value.trim(),
    committente: document.getElementById('cantiereCommittente').value.trim(),
    impresa: document.getElementById('cantiereImpresa').value.trim(),
    dl: document.getElementById('cantiereDL').value.trim(),
    cse: document.getElementById('cantiereCSE').value.trim(),
    csp: document.getElementById('cantiereCSP').value.trim(),
    compensoGlobale: parseFloat(document.getElementById('cantiereCompensoGlobale').value) || 0,
    durataPrevistaGiorni: parseInt(document.getElementById('cantiereDurataPrevista').value, 10) || 0,
    note: document.getElementById('cantiereNote').value.trim(),
    createdAt: existing ? existing.createdAt : new Date().toISOString()
  };
  await dbPut('cantieri', obj);
  await loadAllData();
  if (!state.activeCantiereId) state.activeCantiereId = id;
  updateActiveBadge();
  closeModal('modalCantiere'); renderCantieri();
  showToast('Cantiere salvato');
});

// ============================================================
// VIEW: ANAGRAFICHE (operatori / attrezzature / listino)
// ============================================================
document.querySelectorAll('#anagraficaTabs button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#anagraficaTabs button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.currentAnagraficaTab = btn.dataset.tab;
    renderAnagrafiche();
  });
});

function renderAnagrafiche() {
  const tab = state.currentAnagraficaTab;
  const wrap = document.getElementById('anagraficaList');
  let items, renderRow;

  if (tab === 'operatori') {
    items = state.operatori;
    renderRow = o => `
      <div class="card" data-id="${esc(o.id)}">
        <div class="card-row">
          <div><div class="card-title">${esc(o.nome)}</div><div class="card-sub">${esc(o.mansione || '—')}${o.costoOrario ? ' · ' + fmtEuro(o.costoOrario) + '/h' : ''}</div></div>
          <div class="card-actions"><button class="icon-sm-btn" data-action="edit" data-id="${esc(o.id)}">✏️</button><button class="icon-sm-btn" data-action="del" data-id="${esc(o.id)}">🗑️</button></div>
        </div>
      </div>`;
  } else if (tab === 'attrezzature') {
    items = state.attrezzature;
    renderRow = a => `
      <div class="card" data-id="${esc(a.id)}">
        <div class="card-row">
          <div><div class="card-title">${a.tipo === 'veicolo' ? '🚚' : '🛠️'} ${esc(a.nome)}</div><div class="card-sub">${a.costoOrario ? fmtEuro(a.costoOrario) + '/h' : 'Costo orario non impostato'}</div></div>
          <div class="card-actions"><button class="icon-sm-btn" data-action="edit" data-id="${esc(a.id)}">✏️</button><button class="icon-sm-btn" data-action="del" data-id="${esc(a.id)}">🗑️</button></div>
        </div>
      </div>`;
  } else {
    items = state.listino;
    renderRow = l => `
      <div class="card" data-id="${esc(l.id)}">
        <div class="card-row">
          <div><div class="card-title">${esc(l.nome)}</div><div class="card-sub">Costo ${fmtEuro(l.costoUnitario)} / ${esc(l.unita || 'unità')}${l.compensoUnitario ? ' · Compenso ' + fmtEuro(l.compensoUnitario) : ''}</div></div>
          <div class="card-actions"><button class="icon-sm-btn" data-action="edit" data-id="${esc(l.id)}">✏️</button><button class="icon-sm-btn" data-action="del" data-id="${esc(l.id)}">🗑️</button></div>
        </div>
      </div>`;
  }

  wrap.innerHTML = items.length ? items.map(renderRow).join('') :
    `<div class="empty-state"><span class="es-icon">📋</span>Nessun elemento. Tocca ＋ per aggiungerlo.</div>`;

  wrap.querySelectorAll('[data-action="edit"]').forEach(b => b.addEventListener('click', () => openModalAnagrafica(tab, b.dataset.id)));
  wrap.querySelectorAll('[data-action="del"]').forEach(b => b.addEventListener('click', () => {
    confirmAction('Eliminare elemento?', 'Non verrà rimosso dai rapporti già salvati, ma non sarà più selezionabile per i nuovi.', async () => {
      const storeMap = { operatori: 'operatori', attrezzature: 'attrezzature', listino: 'listino' };
      await dbDelete(storeMap[tab], b.dataset.id);
      await loadAllData(); renderAnagrafiche();
      showToast('Elemento eliminato');
    });
  }));
}

let anagraficaEditId = null, anagraficaEditTab = null, anagraficaFromRapporto = false;
function openModalAnagrafica(tab, id) {
  anagraficaEditTab = tab; anagraficaEditId = id || null;
  const titleEl = document.getElementById('modalAnagraficaTitle');
  const body = document.getElementById('modalAnagraficaBody');

  if (tab === 'operatori') {
    const o = id ? state.operatori.find(x => x.id === id) : null;
    titleEl.textContent = o ? 'Modifica operatore' : 'Nuovo operatore';
    body.innerHTML = `
      <div class="form-group"><label>Nome *</label><input id="anagNome" value="${esc(o ? esc(o.nome) : '')}"/></div>
      <div class="form-group"><label>Mansione</label><input id="anagMansione" placeholder="Es. Muratore specializzato" value="${esc(o ? esc(o.mansione || '') : '')}"/></div>
      <div class="form-group"><label>Costo orario (€) — opzionale</label><input type="number" step="0.01" id="anagCosto" value="${esc(o ? o.costoOrario ?? '' : '')}"/></div>`;
  } else if (tab === 'attrezzature') {
    const a = id ? state.attrezzature.find(x => x.id === id) : null;
    titleEl.textContent = a ? 'Modifica attrezzatura/veicolo' : 'Nuova attrezzatura/veicolo';
    body.innerHTML = `
      <div class="form-group"><label>Nome *</label><input id="anagNome" value="${esc(a ? esc(a.nome) : '')}"/></div>
      <div class="form-group"><label>Tipo</label>
        <select id="anagTipo"><option value="attrezzatura" ${a && a.tipo === 'attrezzatura' ? 'selected' : ''}>Attrezzatura</option><option value="veicolo" ${a && a.tipo === 'veicolo' ? 'selected' : ''}>Veicolo</option></select>
      </div>
      <div class="form-group"><label>Costo orario (€)</label><input type="number" step="0.01" id="anagCosto" value="${esc(a ? a.costoOrario ?? '' : '')}"/></div>`;
  } else {
    const l = id ? state.listino.find(x => x.id === id) : null;
    titleEl.textContent = l ? 'Modifica lavorazione' : 'Nuova lavorazione (listino)';
    body.innerHTML = `
      <div class="form-group"><label>Nome lavorazione *</label><input id="anagNome" value="${esc(l ? esc(l.nome) : '')}"/></div>
      <div class="form-group"><label>Unità di misura</label><input id="anagUnita" placeholder="mq, m³, kg, cad…" value="${esc(l ? esc(l.unita || '') : '')}"/></div>
      <div class="form-group"><label>Costo unitario (€) * <span style="font-weight:400;color:var(--text2);">— quanto costa all'azienda</span></label><input type="number" step="0.01" id="anagCosto" value="${esc(l ? l.costoUnitario ?? '' : '')}"/></div>
      <div class="form-group"><label>Compenso unitario (€) — opzionale <span style="font-weight:400;color:var(--text2);">— quanto viene pagato dal cliente</span></label><input type="number" step="0.01" id="anagCompenso" value="${esc(l ? l.compensoUnitario ?? '' : '')}"/></div>`;
  }
  openModal('modalAnagrafica');
}
document.getElementById('btnNuovaVoceListinoDaRapporto').addEventListener('click', () => {
  anagraficaFromRapporto = true;
  openModalAnagrafica('listino', null);
});

document.getElementById('btnSalvaAnagrafica').addEventListener('click', async () => {
  const tab = anagraficaEditTab;
  const nome = document.getElementById('anagNome').value.trim();
  if (!nome) { showToast('Il nome è obbligatorio'); return; }
  const id = anagraficaEditId || uuid();

  if (tab === 'operatori') {
    await dbPut('operatori', { id, nome, mansione: document.getElementById('anagMansione').value.trim(), costoOrario: parseFloat(document.getElementById('anagCosto').value) || 0 });
  } else if (tab === 'attrezzature') {
    await dbPut('attrezzature', { id, nome, tipo: document.getElementById('anagTipo').value, costoOrario: parseFloat(document.getElementById('anagCosto').value) || 0 });
  } else {
    const costo = parseFloat(document.getElementById('anagCosto').value);
    if (!costo && costo !== 0) { showToast('Il costo unitario è obbligatorio'); return; }
    await dbPut('listino', { id, nome, unita: document.getElementById('anagUnita').value.trim(), costoUnitario: costo, compensoUnitario: parseFloat(document.getElementById('anagCompenso').value) || 0 });
  }
  await loadAllData();
  closeModal('modalAnagrafica');

  if (anagraficaFromRapporto && tab === 'listino' && rapportoForm) {
    // torna al rapporto in compilazione con la nuova voce già selezionata in una riga
    rapportoForm.lavorazioniSvolte.push({ lavorazioneId: id, quantita: '' });
    renderSubLavorazioni(); recalcTotali();
    showToast('Voce di listino creata e aggiunta al rapporto');
  } else {
    renderAnagrafiche();
    showToast('Salvato');
  }
  anagraficaFromRapporto = false;
});

// ============================================================
// VIEW: RAPPORTI (lista + filtro mese)
// ============================================================
function meseKey(iso) { return iso ? iso.slice(0, 7) : ''; }
function meseLabel(key) {
  const [y, m] = key.split('-');
  const mesi = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
  return `${mesi[parseInt(m, 10) - 1]} ${y}`;
}

function renderRapportiView() {
  const has = !!state.activeCantiereId;
  document.getElementById('rapportiNoCantiere').classList.toggle('hidden', has);
  document.getElementById('rapportiWrap').classList.toggle('hidden', !has);
  if (!has) return;

  const rapportiCantiere = state.rapporti.filter(r => r.cantiereId === state.activeCantiereId);
  const mesi = [...new Set(rapportiCantiere.map(r => meseKey(r.data)))].sort().reverse();
  const sel = document.getElementById('rapportiMeseFiltro');
  const currentSel = sel.value;
  sel.innerHTML = `<option value="">Tutti i mesi</option>` + mesi.map(m => `<option value="${esc(m)}">${meseLabel(m)}</option>`).join('');
  if (mesi.includes(currentSel)) sel.value = currentSel;

  renderRapportiList();
}
document.getElementById('rapportiMeseFiltro').addEventListener('change', renderRapportiList);

function renderRapportiList() {
  const meseFiltro = document.getElementById('rapportiMeseFiltro').value;
  let list = state.rapporti.filter(r => r.cantiereId === state.activeCantiereId);
  if (meseFiltro) list = list.filter(r => meseKey(r.data) === meseFiltro);
  list = list.sort((a, b) => b.data.localeCompare(a.data));

  const wrap = document.getElementById('rapportiList');
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-state"><span class="es-icon">📋</span>Nessun rapporto. Tocca ＋ per registrarne uno.</div>`;
    return;
  }
  wrap.innerHTML = list.map(r => `
    <div class="card" data-id="${esc(r.id)}" data-action="open">
      <div class="card-row">
        <div>
          <div class="card-title">${fmtDataIt(r.data)}</div>
          <div class="card-sub">${esc(r.meteo || '')}${r.temperatura !== '' && r.temperatura != null ? ' · ' + r.temperatura + '°C' : ''} · ${(r.operatoriPresenti || []).length} operatori</div>
        </div>
        <span class="chip total">${fmtEuro(r.totali ? r.totali.totale : 0)}</span>
      </div>
    </div>`).join('');

  wrap.querySelectorAll('[data-action="open"]').forEach(el => el.addEventListener('click', () => openDettaglioRapporto(el.dataset.id)));
}

// ── Form rapporto: stato temporaneo sotto-liste ──
let rapportoForm = null; // { id, operatoriPresenti:[], lavorazioniSvolte:[], attrezzatureUso:[], ddt:[], visite:[], foto:[] }

function openModalRapporto(id) {
  const existing = id ? state.rapporti.find(r => r.id === id) : null;
  rapportoForm = existing ? JSON.parse(JSON.stringify(existing)) : {
    id: uuid(), cantiereId: state.activeCantiereId, data: todayIso(), meteo: '☀️ Soleggiato', temperatura: '',
    descrizione: '', avanzamento: '', problemi: '', milestone: '',
    operatoriPresenti: [], lavorazioniSvolte: [], attrezzatureUso: [], ddt: [], visite: [], foto: [],
    noteDL: '', noteCSE: '', noteCSP: ''
  };
  // migrazione da vecchio campo unico "noteTecniche" (versioni precedenti alla v1.2)
  if (rapportoForm.noteTecniche && !rapportoForm.noteDL && !rapportoForm.noteCSE && !rapportoForm.noteCSP) {
    rapportoForm.noteDL = rapportoForm.noteTecniche;
  }
  document.getElementById('modalRapportoTitle').textContent = existing ? 'Modifica rapporto' : 'Nuovo rapporto';
  document.getElementById('rapportoId').value = rapportoForm.id;
  document.getElementById('rapportoData').value = rapportoForm.data;
  document.getElementById('rapportoMeteo').value = rapportoForm.meteo;
  document.getElementById('rapportoTemp').value = rapportoForm.temperatura;
  document.getElementById('rapportoDescrizione').value = rapportoForm.descrizione;
  document.getElementById('rapportoAvanzamento').value = rapportoForm.avanzamento ?? '';
  document.getElementById('rapportoProblemi').value = rapportoForm.problemi || '';
  document.getElementById('rapportoMilestone').value = rapportoForm.milestone || '';
  document.getElementById('rapportoNoteDL').value = rapportoForm.noteDL || '';
  document.getElementById('rapportoNoteCSE').value = rapportoForm.noteCSE || '';
  document.getElementById('rapportoNoteCSP').value = rapportoForm.noteCSP || '';

  renderSubOperatori(); renderSubLavorazioni(); renderSubAttrezzature(); renderSubDDT(); renderSubVisite(); renderFotoGrid();
  recalcTotali();
  openModal('modalRapporto');
}

// -- Operatori presenti --
function renderSubOperatori() {
  const wrap = document.getElementById('listOperatoriPresenti');
  wrap.innerHTML = rapportoForm.operatoriPresenti.map((row, i) => `
    <div class="sub-item-row" data-idx="${i}">
      <select data-field="operatoreId">
        <option value="">Seleziona operatore…</option>
        ${state.operatori.map(o => `<option value="${esc(o.id)}" ${row.operatoreId === o.id ? 'selected' : ''}>${esc(o.nome)}</option>`).join('')}
      </select>
      <input type="number" step="0.5" min="0" placeholder="Ore" style="max-width:80px;" data-field="ore" value="${esc(row.ore ?? '')}"/>
      <button type="button" class="icon-sm-btn" data-action="rm">🗑️</button>
    </div>`).join('');
  bindSubList(wrap, 'operatoriPresenti', renderSubOperatori);
}
document.getElementById('btnAddOperatorePresente').addEventListener('click', () => {
  rapportoForm.operatoriPresenti.push({ operatoreId: '', ore: '' }); renderSubOperatori();
});

// -- Lavorazioni svolte --
function renderSubLavorazioni() {
  const wrap = document.getElementById('listLavorazioniSvolte');
  wrap.innerHTML = rapportoForm.lavorazioniSvolte.map((row, i) => `
    <div class="sub-item-row" data-idx="${i}">
      <select data-field="lavorazioneId">
        <option value="">Seleziona lavorazione…</option>
        ${state.listino.map(l => `<option value="${esc(l.id)}" ${row.lavorazioneId === l.id ? 'selected' : ''}>${esc(l.nome)}</option>`).join('')}
      </select>
      <input type="number" step="0.01" min="0" placeholder="Q.tà" style="max-width:80px;" data-field="quantita" value="${esc(row.quantita ?? '')}"/>
      <button type="button" class="icon-sm-btn" data-action="rm">🗑️</button>
    </div>`).join('');
  bindSubList(wrap, 'lavorazioniSvolte', renderSubLavorazioni);
}
document.getElementById('btnAddLavorazioneSvolta').addEventListener('click', () => {
  rapportoForm.lavorazioniSvolte.push({ lavorazioneId: '', quantita: '' }); renderSubLavorazioni();
});

// -- Attrezzature in uso --
function renderSubAttrezzature() {
  const wrap = document.getElementById('listAttrezzatureUso');
  wrap.innerHTML = rapportoForm.attrezzatureUso.map((row, i) => `
    <div class="sub-item-row" data-idx="${i}">
      <select data-field="attrezzaturaId">
        <option value="">Seleziona attrezzatura/veicolo…</option>
        ${state.attrezzature.map(a => `<option value="${esc(a.id)}" ${row.attrezzaturaId === a.id ? 'selected' : ''}>${esc(a.nome)}</option>`).join('')}
      </select>
      <input type="number" step="0.5" min="0" placeholder="Ore" style="max-width:80px;" data-field="ore" value="${esc(row.ore ?? '')}"/>
      <button type="button" class="icon-sm-btn" data-action="rm">🗑️</button>
    </div>`).join('');
  bindSubList(wrap, 'attrezzatureUso', renderSubAttrezzature);
}
document.getElementById('btnAddAttrezzaturaUso').addEventListener('click', () => {
  rapportoForm.attrezzatureUso.push({ attrezzaturaId: '', ore: '' }); renderSubAttrezzature();
});

// -- DDT --
function renderSubDDT() {
  const wrap = document.getElementById('listDDT');
  wrap.innerHTML = rapportoForm.ddt.map((row, i) => `
    <div class="sub-item-row" data-idx="${i}" style="flex-wrap:wrap;">
      <input placeholder="Fornitore" data-field="fornitore" value="${esc(row.fornitore || '')}" style="min-width:110px;"/>
      <input placeholder="Materiale" data-field="materiale" value="${esc(row.materiale || '')}" style="min-width:110px;"/>
      <input type="number" step="0.01" placeholder="Q.tà" data-field="quantita" value="${esc(row.quantita ?? '')}" style="max-width:70px;"/>
      <input placeholder="Unità" data-field="unita" value="${esc(row.unita || '')}" style="max-width:70px;"/>
      <button type="button" class="icon-sm-btn" data-action="rm">🗑️</button>
    </div>`).join('');
  bindSubList(wrap, 'ddt', renderSubDDT);
}
document.getElementById('btnAddDDT').addEventListener('click', () => {
  rapportoForm.ddt.push({ fornitore: '', materiale: '', quantita: '', unita: '' }); renderSubDDT();
});

// -- Visite --
function renderSubVisite() {
  const wrap = document.getElementById('listVisite');
  wrap.innerHTML = rapportoForm.visite.map((row, i) => `
    <div class="sub-item-row" data-idx="${i}" style="flex-wrap:wrap;">
      <input placeholder="Ruolo (DL, CSE, ASL…)" data-field="ruolo" value="${esc(row.ruolo || '')}" style="min-width:120px;"/>
      <input placeholder="Nome" data-field="nome" value="${esc(row.nome || '')}" style="min-width:100px;"/>
      <input placeholder="Note" data-field="note" value="${esc(row.note || '')}" style="min-width:100px;"/>
      <button type="button" class="icon-sm-btn" data-action="rm">🗑️</button>
    </div>`).join('');
  bindSubList(wrap, 'visite', renderSubVisite);
}
document.getElementById('btnAddVisita').addEventListener('click', () => {
  rapportoForm.visite.push({ ruolo: '', nome: '', note: '' }); renderSubVisite();
});

// -- Delegazione eventi comune per le sotto-liste --
function bindSubList(container, key, rerender) {
  container.querySelectorAll('input,select').forEach(el => {
    el.addEventListener('input', () => {
      const idx = parseInt(el.closest('[data-idx]').dataset.idx, 10);
      rapportoForm[key][idx][el.dataset.field] = el.value;
      recalcTotali();
    });
  });
  container.querySelectorAll('[data-action="rm"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.closest('[data-idx]').dataset.idx, 10);
      rapportoForm[key].splice(idx, 1);
      rerender(); recalcTotali();
    });
  });
}

// -- Foto --
function renderFotoGrid() {
  const grid = document.getElementById('rapportoFotoGrid');
  const addBtn = document.getElementById('btnAddFotoRapporto');
  grid.querySelectorAll('.photo-thumb').forEach(el => el.remove());
  rapportoForm.foto.forEach((b64, i) => {
    const div = document.createElement('div');
    div.className = 'photo-thumb';
    div.innerHTML = `<img src="${safeImg(b64)}"/><button type="button" class="rm" data-idx="${i}">✕</button>`;
    grid.insertBefore(div, addBtn);
  });
  grid.querySelectorAll('.rm').forEach(btn => btn.addEventListener('click', () => {
    rapportoForm.foto.splice(parseInt(btn.dataset.idx, 10), 1);
    renderFotoGrid();
  }));
}
document.getElementById('btnAddFotoRapporto').addEventListener('click', () => document.getElementById('rapportoFotoInput').click());
document.getElementById('rapportoFotoInput').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  for (const f of files) {
    try { rapportoForm.foto.push(await resizeImageFile(f)); } catch (err) { console.warn(err); }
  }
  renderFotoGrid();
  e.target.value = '';
});

function resizeImageFile(file, maxW = 1920, maxH = 1080, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; };
    reader.onerror = reject;
    img.onload = () => {
      let { width, height } = img;
      const ratio = Math.min(1, maxW / width, maxH / height);
      width = Math.round(width * ratio); height = Math.round(height * ratio);
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// -- Calcolo totali --
function recalcTotali() {
  let manodopera = 0, lavorazioni = 0, attrezzature = 0, ricavi = 0, ricaviDaCompensiLavorazione = 0;
  rapportoForm.operatoriPresenti.forEach(row => {
    const o = state.operatori.find(x => x.id === row.operatoreId);
    if (o) manodopera += (parseFloat(row.ore) || 0) * (o.costoOrario || 0);
  });
  rapportoForm.lavorazioniSvolte.forEach(row => {
    const l = state.listino.find(x => x.id === row.lavorazioneId);
    if (l) {
      lavorazioni += (parseFloat(row.quantita) || 0) * (l.costoUnitario || 0);
      if (l.compensoUnitario) ricaviDaCompensiLavorazione += (parseFloat(row.quantita) || 0) * l.compensoUnitario;
    }
  });
  rapportoForm.attrezzatureUso.forEach(row => {
    const a = state.attrezzature.find(x => x.id === row.attrezzaturaId);
    if (a) attrezzature += (parseFloat(row.ore) || 0) * (a.costoOrario || 0);
  });
  const totale = manodopera + lavorazioni + attrezzature;

  // ricavi: somma compensi per lavorazione; se nessuno impostato, usa il ricavo giornaliero
  // di riferimento dal compenso globale del cantiere (compenso ÷ durata prevista)
  const cantiere = state.cantieri.find(c => c.id === rapportoForm.cantiereId);
  if (ricaviDaCompensiLavorazione > 0) {
    ricavi = ricaviDaCompensiLavorazione;
  } else if (cantiere && cantiere.compensoGlobale && cantiere.durataPrevistaGiorni) {
    ricavi = cantiere.compensoGlobale / cantiere.durataPrevistaGiorni;
  }
  const margine = ricavi - totale;

  document.getElementById('totManodopera').textContent = fmtEuro(manodopera);
  document.getElementById('totLavorazioni').textContent = fmtEuro(lavorazioni);
  document.getElementById('totAttrezzature').textContent = fmtEuro(attrezzature);
  document.getElementById('totGenerale').textContent = fmtEuro(totale);
  document.getElementById('totRicavi').textContent = fmtEuro(ricavi);
  const margEl = document.getElementById('totMargine');
  margEl.textContent = fmtEuro(margine);
  margEl.style.background = margine < 0 ? 'var(--danger)' : 'var(--success)';
  return { manodopera, lavorazioni, attrezzature, totale, ricavi, margine };
}
['rapportoData', 'rapportoMeteo', 'rapportoTemp', 'rapportoDescrizione', 'rapportoAvanzamento', 'rapportoProblemi', 'rapportoMilestone', 'rapportoNoteDL', 'rapportoNoteCSE', 'rapportoNoteCSP'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => {
    rapportoForm.data = document.getElementById('rapportoData').value;
    rapportoForm.meteo = document.getElementById('rapportoMeteo').value;
    rapportoForm.temperatura = document.getElementById('rapportoTemp').value;
    rapportoForm.descrizione = document.getElementById('rapportoDescrizione').value;
    rapportoForm.avanzamento = document.getElementById('rapportoAvanzamento').value;
    rapportoForm.problemi = document.getElementById('rapportoProblemi').value;
    rapportoForm.milestone = document.getElementById('rapportoMilestone').value;
    rapportoForm.noteDL = document.getElementById('rapportoNoteDL').value;
    rapportoForm.noteCSE = document.getElementById('rapportoNoteCSE').value;
    rapportoForm.noteCSP = document.getElementById('rapportoNoteCSP').value;
  });
});

document.getElementById('btnSalvaRapporto').addEventListener('click', async () => {
  if (!rapportoForm.data) { showToast('La data è obbligatoria'); return; }
  rapportoForm.totali = recalcTotali();
  rapportoForm.updatedAt = new Date().toISOString();
  if (!rapportoForm.createdAt) rapportoForm.createdAt = rapportoForm.updatedAt;
  await dbPut('rapporti', rapportoForm);
  await loadAllData();
  checkRapportoOdiernoNotice();
  closeModal('modalRapporto');
  renderRapportiView();
  showToast('Rapporto salvato');
});

// ── Dettaglio rapporto (sola lettura) ──
let dettaglioRapportoId = null;
function openDettaglioRapporto(id) {
  dettaglioRapportoId = id;
  const r = state.rapporti.find(x => x.id === id);
  if (!r) return;
  const nomeOp = oid => (state.operatori.find(o => o.id === oid) || {}).nome || '—';
  const nomeLav = lid => (state.listino.find(l => l.id === lid) || {}).nome || '—';
  const nomeAtt = aid => (state.attrezzature.find(a => a.id === aid) || {}).nome || '—';

  const body = document.getElementById('dettaglioRapportoBody');
  body.innerHTML = `
    <h3 class="section-title" style="margin-top:0;">${fmtDataIt(r.data)} — ${esc(r.meteo || '')}${r.temperatura ? ' · ' + esc(String(r.temperatura)) + '°C' : ''}</h3>
    ${r.avanzamento !== '' && r.avanzamento != null ? `<p><span class="chip">Avanzamento lavori: ${esc(String(r.avanzamento))}%</span></p>` : ''}
    ${r.descrizione ? `<p>${esc(r.descrizione)}</p>` : ''}
    ${r.problemi ? `<h3 class="section-title">⚠️ Problemi / Non conformità</h3><p>${esc(r.problemi)}</p>` : ''}
    ${r.milestone ? `<h3 class="section-title">🏁 Milestone</h3><p>${esc(r.milestone)}</p>` : ''}

    ${r.operatoriPresenti && r.operatoriPresenti.length ? `<h3 class="section-title">👷 Operatori</h3>` + r.operatoriPresenti.map(o => `<div class="card-row"><span>${esc(nomeOp(o.operatoreId))}</span><span>${esc(String(o.ore || 0))} h</span></div>`).join('') : ''}

    ${r.lavorazioniSvolte && r.lavorazioniSvolte.length ? `<h3 class="section-title">🧱 Lavorazioni</h3>` + r.lavorazioniSvolte.map(l => `<div class="card-row"><span>${esc(nomeLav(l.lavorazioneId))}</span><span>${esc(String(l.quantita || 0))}</span></div>`).join('') : ''}

    ${r.attrezzatureUso && r.attrezzatureUso.length ? `<h3 class="section-title">🚜 Attrezzature/veicoli</h3>` + r.attrezzatureUso.map(a => `<div class="card-row"><span>${esc(nomeAtt(a.attrezzaturaId))}</span><span>${esc(String(a.ore || 0))} h</span></div>`).join('') : ''}

    ${r.ddt && r.ddt.length ? `<h3 class="section-title">📦 DDT</h3>` + r.ddt.map(d => `<div class="card-row"><span>${esc(d.fornitore)} — ${esc(d.materiale)}</span><span>${esc(String(d.quantita || ''))} ${esc(d.unita || '')}</span></div>`).join('') : ''}

    ${r.visite && r.visite.length ? `<h3 class="section-title">🧑‍💼 Visite</h3>` + r.visite.map(v => `<div class="card-row"><span>${esc(v.ruolo)} — ${esc(v.nome)}</span><span>${esc(v.note || '')}</span></div>`).join('') : ''}

    ${r.foto && r.foto.length ? `<h3 class="section-title">📷 Foto</h3><div class="photo-grid">` + r.foto.map(b64 => `<div class="photo-thumb"><img src="${safeImg(b64)}"/></div>`).join('') + `</div>` : ''}

    ${r.noteDL ? `<h3 class="section-title">📝 Note DL</h3><p>${esc(r.noteDL)}</p>` : ''}
    ${r.noteCSE ? `<h3 class="section-title">📝 Note CSE</h3><p>${esc(r.noteCSE)}</p>` : ''}
    ${r.noteCSP ? `<h3 class="section-title">📝 Note CSP</h3><p>${esc(r.noteCSP)}</p>` : ''}

    <h3 class="section-title">💰 Economia della giornata</h3>
    <div class="card">
      <div class="card-row"><span>Manodopera</span><strong>${fmtEuro(r.totali ? r.totali.manodopera : 0)}</strong></div>
      <div class="card-row"><span>Lavorazioni</span><strong>${fmtEuro(r.totali ? r.totali.lavorazioni : 0)}</strong></div>
      <div class="card-row"><span>Attrezzature</span><strong>${fmtEuro(r.totali ? r.totali.attrezzature : 0)}</strong></div>
      <div class="card-row" style="border-top:1px solid var(--border);padding-top:6px;margin-top:6px;"><strong>Totale costi</strong><span class="chip total">${fmtEuro(r.totali ? r.totali.totale : 0)}</span></div>
      <div class="card-row" style="margin-top:8px;"><span>Ricavi (compensi)</span><strong>${fmtEuro(r.totali ? r.totali.ricavi : 0)}</strong></div>
      <div class="card-row" style="border-top:1px solid var(--border);padding-top:6px;margin-top:4px;"><strong>Margine</strong><span class="chip total" style="background:${(r.totali && r.totali.margine < 0) ? 'var(--danger)' : 'var(--success)'};">${fmtEuro(r.totali ? r.totali.margine : 0)}</span></div>
    </div>`;
  openModal('modalDettaglioRapporto');
}
document.getElementById('btnStampaRapportoDett').addEventListener('click', () => {
  const includiEconomia = document.getElementById('chkStampaEconomiaDett').checked;
  stampaRapporto(dettaglioRapportoId, includiEconomia);
});

// ============================================================
// RICERCA — full-text tra tutti i rapporti salvati (tutti i cantieri)
// ============================================================
function rapportoSearchableText(r) {
  const parts = [
    r.descrizione, r.problemi, r.milestone, r.noteDL, r.noteCSE, r.noteCSP, r.meteo,
    ...(r.ddt || []).map(d => `${d.fornitore || ''} ${d.materiale || ''}`),
    ...(r.visite || []).map(v => `${v.ruolo || ''} ${v.nome || ''} ${v.note || ''}`)
  ];
  return parts.filter(Boolean).join(' \n ');
}

function highlightSnippet(text, query) {
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return esc(text.slice(0, 120)) + (text.length > 120 ? '…' : '');
  const start = Math.max(0, idx - 40);
  const end = Math.min(text.length, idx + query.length + 60);
  const snippet = text.slice(start, end);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const before = esc(snippet.slice(0, idx - start));
  const match = esc(snippet.slice(idx - start, idx - start + query.length));
  const after = esc(snippet.slice(idx - start + query.length));
  return prefix + before + '<mark>' + match + '</mark>' + after + suffix;
}

function performSearch(query) {
  const resultsEl = document.getElementById('searchResults');
  const infoEl = document.getElementById('searchResultsInfo');
  query = query.trim();
  if (query.length < 2) {
    resultsEl.innerHTML = '';
    infoEl.textContent = query.length ? 'Scrivi almeno 2 caratteri.' : '';
    return;
  }
  const q = query.toLowerCase();
  const matches = (state.rapporti || [])
    .map(r => ({ r, text: rapportoSearchableText(r) }))
    .filter(({ text }) => text.toLowerCase().includes(q))
    .sort((a, b) => b.r.data.localeCompare(a.r.data))
    .slice(0, 50);

  infoEl.textContent = matches.length
    ? `${matches.length} risultat${matches.length === 1 ? 'o' : 'i'} trovat${matches.length === 1 ? 'o' : 'i'}`
    : 'Nessun risultato.';

  resultsEl.innerHTML = matches.map(({ r, text }) => {
    const c = state.cantieri.find(x => x.id === r.cantiereId);
    return `<div class="search-result" data-id="${esc(r.id)}">
      <div class="sr-top"><span>${esc(c ? c.nome : 'Cantiere eliminato')}</span><span>${fmtDataIt(r.data)}</span></div>
      <div class="sr-snippet">${highlightSnippet(text, query)}</div>
    </div>`;
  }).join('');

  resultsEl.querySelectorAll('.search-result').forEach(el => {
    el.addEventListener('click', () => {
      closeModal('modalSearch');
      openDettaglioRapporto(el.dataset.id);
    });
  });
}

document.getElementById('searchBtn').addEventListener('click', () => {
  document.getElementById('searchInput').value = '';
  document.getElementById('searchResults').innerHTML = '';
  document.getElementById('searchResultsInfo').textContent = '';
  openModal('modalSearch');
  setTimeout(() => document.getElementById('searchInput').focus(), 50);
});
document.getElementById('searchInput').addEventListener('input', (e) => performSearch(e.target.value));
document.getElementById('btnModificaRapportoDett').addEventListener('click', () => {
  closeModal('modalDettaglioRapporto');
  openModalRapporto(dettaglioRapportoId);
});
document.getElementById('btnEliminaRapportoDett').addEventListener('click', () => {
  confirmAction('Eliminare rapporto?', 'L\'operazione non è reversibile.', async () => {
    await dbDelete('rapporti', dettaglioRapportoId);
    await loadAllData();
    closeModal('modalDettaglioRapporto');
    renderRapportiView();
    showToast('Rapporto eliminato');
  });
});

// ============================================================
// VIEW: RIEPILOGO MENSILE
// ============================================================
function renderRiepilogo() {
  const selC = document.getElementById('riepilogoCantiere');
  const selM = document.getElementById('riepilogoMese');
  const prevC = selC.value || state.activeCantiereId || '';
  const prevM = selM.value;

  selC.innerHTML = `<option value="">— seleziona cantiere —</option>` + state.cantieri.map(c => `<option value="${esc(c.id)}">${esc(c.nome)}</option>`).join('');
  selC.value = prevC;

  const rapportiCantiere = state.rapporti.filter(r => r.cantiereId === selC.value);
  const mesi = [...new Set(rapportiCantiere.map(r => meseKey(r.data)))].sort().reverse();
  selM.innerHTML = mesi.map(m => `<option value="${esc(m)}">${meseLabel(m)}</option>`).join('') || `<option value="">—</option>`;
  if (mesi.includes(prevM)) selM.value = prevM;

  computeRiepilogo();
}
document.getElementById('riepilogoCantiere').addEventListener('change', renderRiepilogo);
document.getElementById('riepilogoMese').addEventListener('change', computeRiepilogo);

function computeRiepilogo() {
  const cantiereId = document.getElementById('riepilogoCantiere').value;
  const mese = document.getElementById('riepilogoMese').value;
  const wrap = document.getElementById('riepilogoContent');
  if (!cantiereId || !mese) {
    wrap.innerHTML = `<div class="empty-state"><span class="es-icon">📊</span>Seleziona cantiere e mese.</div>`;
    return;
  }
  const rapporti = state.rapporti.filter(r => r.cantiereId === cantiereId && meseKey(r.data) === mese);
  if (!rapporti.length) {
    wrap.innerHTML = `<div class="empty-state"><span class="es-icon">📊</span>Nessun rapporto in questo mese.</div>`;
    return;
  }
  let manodopera = 0, lavorazioni = 0, attrezzature = 0, totale = 0, ricavi = 0;
  let giorniPioggia = 0;
  const oreOperatori = {};
  rapporti.forEach(r => {
    manodopera += r.totali?.manodopera || 0;
    lavorazioni += r.totali?.lavorazioni || 0;
    attrezzature += r.totali?.attrezzature || 0;
    totale += r.totali?.totale || 0;
    ricavi += r.totali?.ricavi || 0;
    if ((r.meteo || '').includes('Pioggia')) giorniPioggia++;
    (r.operatoriPresenti || []).forEach(o => {
      const nome = (state.operatori.find(x => x.id === o.operatoreId) || {}).nome || 'Sconosciuto';
      oreOperatori[nome] = (oreOperatori[nome] || 0) + (parseFloat(o.ore) || 0);
    });
  });
  const margineMese = ricavi - totale;

  wrap.innerHTML = `
    <table class="rp-table" style="margin-bottom:16px;">
      <tbody>
        <tr><td>Giorni con rapporto</td><td>${rapporti.length}</td></tr>
        <tr><td>Giorni di pioggia</td><td>${giorniPioggia}</td></tr>
        <tr><td>Totale manodopera</td><td>${fmtEuro(manodopera)}</td></tr>
        <tr><td>Totale lavorazioni</td><td>${fmtEuro(lavorazioni)}</td></tr>
        <tr><td>Totale attrezzature/veicoli</td><td>${fmtEuro(attrezzature)}</td></tr>
        <tr><td>Totale ricavi (compensi)</td><td>${fmtEuro(ricavi)}</td></tr>
      </tbody>
      <tfoot>
        <tr><td>Totale costi mensile</td><td>${fmtEuro(totale)}</td></tr>
        <tr><td>Margine mensile</td><td style="color:${margineMese < 0 ? 'var(--danger)' : 'var(--success)'};">${fmtEuro(margineMese)}</td></tr>
      </tfoot>
    </table>
    <h3 class="section-title">Ore per operatore</h3>
    <table class="rp-table">
      <thead><tr><th>Operatore</th><th>Ore totali</th></tr></thead>
      <tbody>${Object.entries(oreOperatori).map(([n, h]) => `<tr><td>${esc(n)}</td><td>${h}</td></tr>`).join('') || '<tr><td colspan="2">—</td></tr>'}</tbody>
    </table>`;
}

// ============================================================
// STAMPA PDF (via finestra di stampa del browser — nessuna libreria esterna)
// ============================================================
function printCss() {
  return `
    @page { size: A4; margin: 16mm 14mm; }
    * { box-sizing:border-box; }
    body { font-family: system-ui, sans-serif; color:#212121; margin:0; padding:0; font-size:12.5px; }
    header.ph { display:flex; align-items:center; gap:12px; border-bottom:3px solid #e65100; padding-bottom:10px; margin-bottom:14px; }
    header.ph img { width:40px; height:40px; border-radius:9px; }
    header.ph .ph-title { font-size:18px; font-weight:900; color:#bf360c; }
    header.ph .ph-sub { font-size:11px; color:#666; }
    h2.pt { font-size:15px; color:#bf360c; margin:16px 0 6px; border-bottom:1px solid #ffcc80; padding-bottom:3px; }
    table.pdt { width:100%; border-collapse:collapse; margin-bottom:6px; font-size:11.5px; }
    table.pdt th, table.pdt td { border:1px solid #eee; padding:5px 7px; text-align:left; }
    table.pdt th { background:#fff3e0; color:#bf360c; }
    table.pdt tfoot td { font-weight:800; background:#fff8e1; }
    .p-row { display:flex; justify-content:space-between; padding:3px 0; border-bottom:1px dashed #eee; }
    .p-margine-pos { color:#2e7d32; font-weight:800; }
    .p-margine-neg { color:#c62828; font-weight:800; }
    footer.pf { margin-top:24px; border-top:1px solid #eee; padding-top:8px; font-size:10px; color:#999; text-align:center; }
    .photos { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0; }
    .photos img { width:70px; height:70px; object-fit:cover; border-radius:6px; border:1px solid #ddd; }
    table.gg-table th, table.gg-table td { vertical-align:top; }
    table.gg-table td.gg-data { white-space:nowrap; font-weight:700; }
    table.gg-table .gg-meteo { font-weight:400; color:#666; font-size:10.5px; }
    table.gg-table td.gg-annot p { margin:0 0 4px; }
    table.gg-table td.gg-mezzi div { margin-bottom:2px; }
    .gg-firme { display:flex; justify-content:space-between; gap:24px; margin-top:34px; page-break-inside:avoid; }
    .gg-firma-box { flex:1; text-align:center; font-size:11px; font-weight:700; color:#666; border-top:1px solid #999; padding-top:6px; }
    @media print { button { display:none !important; } tr { page-break-inside:avoid; } }

    .fp-page { page-break-after: always; min-height: 246mm; display:flex; flex-direction:column; }
    .fp-band { background: linear-gradient(135deg, #e65100, #bf360c); border-radius: 14px; padding: 26px 28px; color:#fff; display:flex; align-items:center; gap:18px; margin-bottom: 28px; }
    .fp-band img { width:56px; height:56px; border-radius:14px; flex-shrink:0; }
    .fp-band-txt { flex:1; }
    .fp-eyebrow { font-size:11px; letter-spacing:2px; text-transform:uppercase; opacity:.85; margin:0 0 4px; }
    .fp-title { font-size:28px; font-weight:900; margin:0; letter-spacing:.5px; }
    .fp-cantiere { font-size:14px; font-weight:600; margin:6px 0 0; opacity:.95; }
    .fp-info { border:1px solid #ffcc80; border-radius:10px; padding:4px 18px; margin-bottom:26px; }
    .fp-info .p-row span { color:#8d6e63; }
    .fp-info .p-row strong { color:#212121; }
    .fp-meta { text-align:center; color:#bf360c; font-weight:800; font-size:13px; letter-spacing:1px; text-transform:uppercase; margin-bottom:auto; }
    .fp-firme { display:flex; justify-content:space-between; gap:28px; margin-top:60px; page-break-inside:avoid; }
    .fp-firma-box { flex:1; text-align:center; }
    .fp-firma-label { font-size:11px; font-weight:800; letter-spacing:1px; text-transform:uppercase; color:#bf360c; margin-bottom:34px; }
    .fp-firma-line { border-top:1.5px solid #999; padding-top:6px; font-size:12px; color:#333; min-height:14px; }
    .fp-firma-name { font-weight:700; }
  `;
}
function printHeaderHtml(sottotitolo) {
  return `<header class="ph">
    <img src="assets/icon-192.png"/>
    <div><div class="ph-title">RAPPORTO CANTIERE PRO</div><div class="ph-sub">${esc(sottotitolo)} · stampato il ${new Date().toLocaleString('it-IT')}</div></div>
  </header>`;
}
function printFooterHtml() {
  const licenzaLine = getLicenseHeaderLine();
  return `<footer class="pf">© 2026 Lazzaro Serva - Centola · www.graficaesiti.it · Documento generato da Rapporto Cantiere PRO v${APP_VERSION}${licenzaLine ? '<br/>' + esc(licenzaLine) : ''}</footer>`;
}
function openPrintWindow(bodyHtml, docTitle) {
  const w = window.open('', '_blank');
  if (!w) { showToast('⚠️ Popup bloccato dal browser'); return; }
  w.document.write(`<!DOCTYPE html><html lang="it"><head><meta charset="UTF-8"/><title>${esc(docTitle)}</title><style>${printCss()}</style></head><body>${bodyHtml}</body></html>`);
  w.document.close();
  w.onload = () => { w.focus(); w.print(); };
}

function stampaRapporto(id, includiEconomia = true) {
  const r = state.rapporti.find(x => x.id === id);
  if (!r) return;
  const cantiere = state.cantieri.find(c => c.id === r.cantiereId) || {};
  const nomeOp = oid => (state.operatori.find(o => o.id === oid) || {}).nome || '—';
  const nomeLav = lid => (state.listino.find(l => l.id === lid) || {}).nome || '—';
  const nomeAtt = aid => (state.attrezzature.find(a => a.id === aid) || {}).nome || '—';
  const t = r.totali || {};

  let html = printHeaderHtml(`${esc(cantiere.nome || '')} — ${fmtDataIt(r.data)}`);
  html += `<div class="p-row"><span>Meteo</span><strong>${esc(r.meteo || '—')}${r.temperatura ? ' · ' + esc(String(r.temperatura)) + '°C' : ''}</strong></div>`;
  if (r.avanzamento !== '' && r.avanzamento != null) html += `<div class="p-row"><span>Avanzamento lavori</span><strong>${esc(String(r.avanzamento))}%</strong></div>`;
  if (r.descrizione) html += `<h2 class="pt">Descrizione</h2><p>${esc(r.descrizione)}</p>`;
  if (r.problemi) html += `<h2 class="pt">⚠️ Problemi / Non conformità</h2><p>${esc(r.problemi)}</p>`;
  if (r.milestone) html += `<h2 class="pt">🏁 Milestone</h2><p>${esc(r.milestone)}</p>`;

  if (r.operatoriPresenti && r.operatoriPresenti.length) {
    html += `<h2 class="pt">Operatori presenti</h2><table class="pdt"><thead><tr><th>Nome</th><th>Ore</th></tr></thead><tbody>` +
      r.operatoriPresenti.map(o => `<tr><td>${esc(nomeOp(o.operatoreId))}</td><td>${esc(String(o.ore || 0))}</td></tr>`).join('') + `</tbody></table>`;
  }
  if (r.lavorazioniSvolte && r.lavorazioniSvolte.length) {
    html += `<h2 class="pt">Lavorazioni svolte</h2><table class="pdt"><thead><tr><th>Lavorazione</th><th>Quantità</th></tr></thead><tbody>` +
      r.lavorazioniSvolte.map(l => `<tr><td>${esc(nomeLav(l.lavorazioneId))}</td><td>${esc(String(l.quantita || 0))}</td></tr>`).join('') + `</tbody></table>`;
  }
  if (r.attrezzatureUso && r.attrezzatureUso.length) {
    html += `<h2 class="pt">Attrezzature/veicoli in uso</h2><table class="pdt"><thead><tr><th>Nome</th><th>Ore</th></tr></thead><tbody>` +
      r.attrezzatureUso.map(a => `<tr><td>${esc(nomeAtt(a.attrezzaturaId))}</td><td>${esc(String(a.ore || 0))}</td></tr>`).join('') + `</tbody></table>`;
  }
  if (r.ddt && r.ddt.length) {
    html += `<h2 class="pt">DDT ricevuti</h2><table class="pdt"><thead><tr><th>Fornitore</th><th>Materiale</th><th>Quantità</th></tr></thead><tbody>` +
      r.ddt.map(d => `<tr><td>${esc(d.fornitore || '')}</td><td>${esc(d.materiale || '')}</td><td>${esc(String(d.quantita || ''))} ${esc(d.unita || '')}</td></tr>`).join('') + `</tbody></table>`;
  }
  if (r.visite && r.visite.length) {
    html += `<h2 class="pt">Visite</h2><table class="pdt"><thead><tr><th>Ruolo</th><th>Nome</th><th>Note</th></tr></thead><tbody>` +
      r.visite.map(v => `<tr><td>${esc(v.ruolo || '')}</td><td>${esc(v.nome || '')}</td><td>${esc(v.note || '')}</td></tr>`).join('') + `</tbody></table>`;
  }
  if (r.foto && r.foto.length) {
    html += `<h2 class="pt">Foto</h2><div class="photos">` + r.foto.map(b64 => `<img src="${safeImg(b64)}"/>`).join('') + `</div>`;
  }
  if (r.noteDL) html += `<h2 class="pt">Note Direttore Lavori</h2><p>${esc(r.noteDL)}</p>`;
  if (r.noteCSE) html += `<h2 class="pt">Note CSE</h2><p>${esc(r.noteCSE)}</p>`;
  if (r.noteCSP) html += `<h2 class="pt">Note CSP</h2><p>${esc(r.noteCSP)}</p>`;

  if (includiEconomia) {
    html += `<h2 class="pt">Economia della giornata</h2>
      <div class="p-row"><span>Manodopera</span><strong>${fmtEuro(t.manodopera)}</strong></div>
      <div class="p-row"><span>Lavorazioni</span><strong>${fmtEuro(t.lavorazioni)}</strong></div>
      <div class="p-row"><span>Attrezzature</span><strong>${fmtEuro(t.attrezzature)}</strong></div>
      <div class="p-row"><span><strong>Totale costi</strong></span><strong>${fmtEuro(t.totale)}</strong></div>
      <div class="p-row"><span>Ricavi (compensi)</span><strong>${fmtEuro(t.ricavi)}</strong></div>
      <div class="p-row"><span><strong>Margine</strong></span><span class="${(t.margine || 0) < 0 ? 'p-margine-neg' : 'p-margine-pos'}">${fmtEuro(t.margine)}</span></div>`;
  }

  html += printFooterHtml();
  openPrintWindow(html, `Rapporto ${cantiere.nome || ''} ${r.data}`);
}
document.getElementById('btnStampaGiornaleMensile').addEventListener('click', () => {
  const cantiereId = document.getElementById('riepilogoCantiere').value;
  const mese = document.getElementById('riepilogoMese').value;
  if (!cantiereId || !mese) { showToast('Seleziona cantiere e mese'); return; }
  stampaGiornaleMensile(cantiereId, mese);
});

function frontespizioHtml(cantiere, meseLabelTxt) {
  let info = '';
  if (cantiere.indirizzo) info += `<div class="p-row"><span>Indirizzo</span><strong>${esc(cantiere.indirizzo)}</strong></div>`;
  if (cantiere.committente) info += `<div class="p-row"><span>Committente</span><strong>${esc(cantiere.committente)}</strong></div>`;
  if (cantiere.impresa) info += `<div class="p-row"><span>Impresa esecutrice</span><strong>${esc(cantiere.impresa)}</strong></div>`;
  if (cantiere.dl) info += `<div class="p-row"><span>Direttore dei Lavori</span><strong>${esc(cantiere.dl)}</strong></div>`;
  if (cantiere.cse) info += `<div class="p-row"><span>CSE</span><strong>${esc(cantiere.cse)}</strong></div>`;
  if (cantiere.csp) info += `<div class="p-row"><span>CSP</span><strong>${esc(cantiere.csp)}</strong></div>`;

  return `<div class="fp-page">
    <div class="fp-band">
      <img src="assets/icon-192.png"/>
      <div class="fp-band-txt">
        <p class="fp-eyebrow">Rapporto Cantiere PRO</p>
        <h1 class="fp-title">Giornale dei Lavori</h1>
        <p class="fp-cantiere">${esc(cantiere.nome || '')}</p>
      </div>
    </div>
    <div class="fp-info">${info}</div>
    <p class="fp-meta">Periodo di riferimento · ${esc(meseLabelTxt)}</p>
    <div class="fp-firme">
      <div class="fp-firma-box">
        <div class="fp-firma-label">L'Impresa</div>
        <div class="fp-firma-line">${cantiere.impresa ? `<span class="fp-firma-name">${esc(cantiere.impresa)}</span>` : '&nbsp;'}</div>
      </div>
      <div class="fp-firma-box">
        <div class="fp-firma-label">Il Direttore dei Lavori</div>
        <div class="fp-firma-line">${cantiere.dl ? `<span class="fp-firma-name">${esc(cantiere.dl)}</span>` : '&nbsp;'}</div>
      </div>
    </div>
  </div>`;
}

function stampaGiornaleMensile(cantiereId, mese) {
  const cantiere = state.cantieri.find(c => c.id === cantiereId) || {};
  const rapporti = state.rapporti.filter(r => r.cantiereId === cantiereId && meseKey(r.data) === mese).sort((a, b) => a.data.localeCompare(b.data));
  if (!rapporti.length) { showToast('Nessun rapporto in questo mese'); return; }
  const includiEconomia = document.getElementById('giornaleIncludiEconomia').checked;
  const includiFrontespizio = document.getElementById('giornaleIncludiFrontespizio').checked;

  const nomeOp = oid => (state.operatori.find(o => o.id === oid) || {}).nome || '—';
  const nomeAtt = aid => (state.attrezzature.find(a => a.id === aid) || {}).nome || '—';

  let manodopera = 0, lavorazioni = 0, attrezzature = 0, ricavi = 0, totale = 0, giorniPioggia = 0;
  let righeGiornale = '', righeEconomia = '';
  rapporti.forEach(r => {
    const t = r.totali || {};
    manodopera += t.manodopera || 0; lavorazioni += t.lavorazioni || 0; attrezzature += t.attrezzature || 0;
    ricavi += t.ricavi || 0; totale += t.totale || 0;
    if ((r.meteo || '').includes('Pioggia')) giorniPioggia++;

    // -- colonna "Operai e mezzi" --
    const mezzi = [];
    (r.operatoriPresenti || []).forEach(o => { if (o.operatoreId) mezzi.push(`${esc(nomeOp(o.operatoreId))}${o.ore ? ' — ' + esc(String(o.ore)) + ' h' : ''}`); });
    (r.attrezzatureUso || []).forEach(a => { if (a.attrezzaturaId) mezzi.push(`${esc(nomeAtt(a.attrezzaturaId))}${a.ore ? ' — ' + esc(String(a.ore)) + ' h' : ''}`); });

    // -- colonna "Annotazioni generali e speciali" --
    let annot = '';
    if (r.descrizione) annot += `<p>${esc(r.descrizione)}</p>`;
    if (r.problemi) annot += `<p>⚠️ ${esc(r.problemi)}</p>`;
    if (r.milestone) annot += `<p>🏁 ${esc(r.milestone)}</p>`;
    if (r.visite && r.visite.length) annot += `<p>Visite: ${r.visite.map(v => esc(`${v.ruolo || ''} ${v.nome || ''}`.trim())).join(', ')}</p>`;
    if (!annot) annot = '<p>—</p>';

    righeGiornale += `<tr>
      <td class="gg-data">${fmtDataIt(r.data)}<br/><span class="gg-meteo">${esc(r.meteo || '')}${r.temperatura !== '' && r.temperatura != null ? ' · ' + esc(String(r.temperatura)) + '°C' : ''}</span></td>
      <td class="gg-annot">${annot}</td>
      <td class="gg-mezzi">${mezzi.length ? mezzi.map(m => `<div>${m}</div>`).join('') : '—'}</td>
    </tr>`;

    if (includiEconomia) {
      const margine = (t.ricavi || 0) - (t.totale || 0);
      righeEconomia += `<tr>
        <td>${fmtDataIt(r.data)}</td>
        <td>${(r.operatoriPresenti || []).length}</td>
        <td>${fmtEuro(t.totale)}</td><td>${fmtEuro(t.ricavi)}</td>
        <td class="${margine < 0 ? 'p-margine-neg' : 'p-margine-pos'}">${fmtEuro(margine)}</td>
      </tr>`;
    }
  });
  const margineMese = ricavi - totale;

  let html = includiFrontespizio ? frontespizioHtml(cantiere, meseLabel(mese)) : '';
  html += printHeaderHtml(`Giornale dei Lavori — ${esc(cantiere.nome || '')} — ${meseLabel(mese)}`);
  html += `<div class="p-row"><span>Oggetto</span><strong>${esc(cantiere.nome || '')}${cantiere.indirizzo ? ' · ' + esc(cantiere.indirizzo) : ''}</strong></div>`;
  if (cantiere.committente) html += `<div class="p-row"><span>Committente</span><strong>${esc(cantiere.committente)}</strong></div>`;
  if (cantiere.dl) html += `<div class="p-row"><span>Direttore dei Lavori</span><strong>${esc(cantiere.dl)}</strong></div>`;
  if (cantiere.cse) html += `<div class="p-row"><span>CSE</span><strong>${esc(cantiere.cse)}</strong></div>`;
  if (cantiere.csp) html += `<div class="p-row"><span>CSP</span><strong>${esc(cantiere.csp)}</strong></div>`;

  html += `<h2 class="pt">Giornale dei Lavori — ${meseLabel(mese)}</h2>
    <table class="pdt gg-table">
      <thead><tr><th style="width:15%;">Data e meteo</th><th>Annotazioni generali e speciali</th><th style="width:23%;">Operai e mezzi</th></tr></thead>
      <tbody>${righeGiornale}</tbody>
    </table>`;

  if (includiEconomia) {
    html += `<h2 class="pt">Economia mensile</h2>
      <table class="pdt">
        <thead><tr><th>Data</th><th>Operatori</th><th>Costi</th><th>Ricavi</th><th>Margine</th></tr></thead>
        <tbody>${righeEconomia}</tbody>
        <tfoot><tr><td colspan="2">Totali (${rapporti.length} gg, ${giorniPioggia} di pioggia)</td><td>${fmtEuro(totale)}</td><td>${fmtEuro(ricavi)}</td><td class="${margineMese < 0 ? 'p-margine-neg' : 'p-margine-pos'}">${fmtEuro(margineMese)}</td></tr></tfoot>
      </table>
      <h2 class="pt">Dettaglio costi</h2>
      <div class="p-row"><span>Manodopera</span><strong>${fmtEuro(manodopera)}</strong></div>
      <div class="p-row"><span>Lavorazioni</span><strong>${fmtEuro(lavorazioni)}</strong></div>
      <div class="p-row"><span>Attrezzature/veicoli</span><strong>${fmtEuro(attrezzature)}</strong></div>`;
  }

  html += `<div class="gg-firme">
    <div class="gg-firma-box"><span>L'IMPRESA</span></div>
    <div class="gg-firma-box"><span>IL DIRETTORE DEI LAVORI</span></div>
  </div>`;

  html += printFooterHtml();
  openPrintWindow(html, `Giornale Lavori ${cantiere.nome || ''} ${meseLabel(mese)}`);
}

// ============================================================
// EXPORT / IMPORT JSON
// ============================================================
function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

document.getElementById('btnExportFull').addEventListener('click', () => {
  const payload = {
    version: '1.0', generated_at: new Date().toISOString(), type: 'FULL_BACKUP',
    cantieri: state.cantieri, operatori: state.operatori, attrezzature: state.attrezzature,
    listino: state.listino, rapporti: state.rapporti
  };
  downloadJSON(payload, `rapporto-cantiere-backup-completo-${todayIso()}.json`);
  showToast('Backup completo esportato');
});
document.getElementById('btnExportActive').addEventListener('click', () => {
  if (!state.activeCantiereId) { showToast('Nessun cantiere attivo'); return; }
  const c = state.cantieri.find(x => x.id === state.activeCantiereId);
  const rapporti = state.rapporti.filter(r => r.cantiereId === state.activeCantiereId);
  const payload = {
    version: '1.0', generated_at: new Date().toISOString(), type: 'SINGLE_CANTIERE',
    cantieri: [c], operatori: state.operatori, attrezzature: state.attrezzature,
    listino: state.listino, rapporti
  };
  downloadJSON(payload, `rapporto-cantiere-${(c.nome || 'export').replace(/[^a-z0-9]+/gi, '-')}-${todayIso()}.json`);
  showToast('Cantiere esportato');
});

let importPayload = null;
document.getElementById('btnImportPick').addEventListener('click', () => document.getElementById('importFileInput').click());
document.getElementById('importFileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data.version || !Array.isArray(data.cantieri)) throw new Error('Formato non valido');
    importPayload = data;
    const nCantieri = data.cantieri.length, nRapporti = (data.rapporti || []).length;
    document.getElementById('importRiepilogoTesto').textContent =
      `File valido: ${nCantieri} cantiere/i, ${nRapporti} rapporto/i, ${(data.operatori||[]).length} operatori, ${(data.attrezzature||[]).length} attrezzature, ${(data.listino||[]).length} voci di listino.`;
    openModal('modalImportStrategia');
  } catch (err) {
    showToast('File non valido o corrotto');
  }
});
document.getElementById('btnConfermaImport').addEventListener('click', async () => {
  const strategy = document.querySelector('input[name="importStrategy"]:checked').value; // skip | overwrite
  const data = importPayload;
  const mergeStore = async (storeName, items) => {
    const existingIds = new Set(state[storeName].map(x => x.id));
    for (const item of (items || [])) {
      if (existingIds.has(item.id) && strategy === 'skip') continue;
      await dbPut(storeName, item);
    }
  };
  await mergeStore('cantieri', data.cantieri);
  await mergeStore('operatori', data.operatori);
  await mergeStore('attrezzature', data.attrezzature);
  await mergeStore('listino', data.listino);
  await mergeStore('rapporti', data.rapporti);
  await loadAllData();
  updateActiveBadge();
  closeModal('modalImportStrategia');
  switchView(state.currentView);
  showToast('Importazione completata');
});

// ============================================================
// CONFERMA GENERICA
// ============================================================
let confermaCallback = null;
function confirmAction(titolo, testo, onConfirm) {
  document.getElementById('confermaTitolo').textContent = titolo;
  document.getElementById('confermaTesto').textContent = testo;
  confermaCallback = onConfirm;
  openModal('modalConferma');
}
document.getElementById('btnConfermaOk').addEventListener('click', async () => {
  closeModal('modalConferma');
  if (confermaCallback) await confermaCallback();
  confermaCallback = null;
});

// ============================================================
// MANUALE / HELP
// ============================================================
document.getElementById('helpBtn').addEventListener('click', () => openModal('modalHelp'));

async function clearTechnicalCacheAndReload() {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
  } catch (e) { console.warn('Errore durante il reset cache:', e); }
  window.location.reload();
}

document.getElementById('btnHardReset').addEventListener('click', () => {
  confirmAction(
    'Cancellare cache e aggiornare?',
    'La cache tecnica e il Service Worker verranno rimossi e la pagina ricaricata da zero. I dati salvati (cantieri, rapporti, anagrafiche) restano intatti.',
    clearTechnicalCacheAndReload
  );
});

// ============================================================
// STATO CONNESSIONE
// ============================================================
function updateStatusDot() {
  document.getElementById('statusDot').classList.toggle('offline', !navigator.onLine);
}
window.addEventListener('online', updateStatusDot);
window.addEventListener('offline', updateStatusDot);

// ============================================================
// SERVICE WORKER + BANNER AGGIORNAMENTO
// ============================================================
let swRegistration = null;
function showUpdateBanner() { document.getElementById('updateBanner').classList.add('visible'); }
function hideUpdateBanner() { document.getElementById('updateBanner').classList.remove('visible'); }
document.getElementById('updateNowBtn').addEventListener('click', () => {
  if (swRegistration && swRegistration.waiting) swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
});
document.getElementById('updateDismissBtn').addEventListener('click', hideUpdateBanner);
navigator.serviceWorker && navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload());

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('service-worker.js').then(reg => {
    swRegistration = reg;
    if (reg.waiting) showUpdateBanner();
    reg.addEventListener('updatefound', () => {
      const newSW = reg.installing;
      if (!newSW) return;
      newSW.addEventListener('statechange', () => {
        if (newSW.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
      });
    });
    setInterval(() => { reg.update().catch(() => {}); }, 60 * 60 * 1000);
  }).catch(() => {});
}

// ============================================================
// INIT
// ============================================================
// Avvio effettivo dell'app (dati, viste): eseguito solo dopo che il
// gate della licenza ha verificato una chiave valida (subito, se la
// sessione salvata su questo dispositivo è ancora utilizzabile, oppure
// dopo che l'utente ha digitato correttamente una chiave e il Worker
// l'ha confermata).
async function startApp() {
  document.getElementById('appVersionChip').textContent = APP_VERSION;
  document.getElementById('helpVersionBadge').textContent = 'v' + APP_VERSION;
  updateLicenseInfoUI();
  showLicenseValidityToast();
  checkLicenseExpiryNotice();
  try {
    db = await openDB();
    await loadAllData();
    if (state.cantieri.length === 1) state.activeCantiereId = state.cantieri[0].id;
  } catch (e) {
    console.error('Errore apertura database:', e);
    showToast('Errore di avvio del database locale');
  }
  updateActiveBadge();
  updateStatusDot();
  switchView('cantieri');
  // Rivalidazione non bloccante: se il dispositivo era offline all'avvio
  // e ora c'è rete, o se è comunque ora di ricontrollare, lo fa in silenzio.
  revalidateLicenseInBackground(false);
}

// Conferma "Data Inizio"/"Data Fine" della licenza, mostrata subito dopo
// lo sblocco (sia dopo l'inserimento della chiave, sia con sessione già valida).
function showLicenseValidityToast() {
  const s = getLicenseSession();
  const l = s && s.license;
  if (!l || !l.inizio || !l.fine) return;
  showToast(`Licenza attiva dal ${fmtDataIt(l.inizio)} al ${fmtDataIt(l.fine)}`, 4200);
}

const SPLASH_MIN_MS = 3700; // 1700ms base + 2000ms richiesti
(function boot() {
  const splashStart = Date.now();
  // C14: la valutazione della licenza parte subito e gira DURANTE lo splash;
  // il gate compare solo quando lo splash ha finito (§33).
  const verdictPromise = evaluateLicenseAtStart().catch(() => ({ ok: false, reason: null }));
  const elapsed = Date.now() - splashStart;
  const wait = Math.max(0, SPLASH_MIN_MS - elapsed);
  setTimeout(async () => {
    const verdict = await verdictPromise;
    const splash = document.getElementById('splashScreen');
    splash.classList.add('splash-hide');
    setTimeout(() => splash.remove(), 550);

    if (verdict.ok) {
      document.getElementById('appShell').classList.remove('hidden');
      startApp();
    } else {
      showGate(verdict.reason ? reasonToMessage(verdict.reason) : '');
    }
  }, wait);
})();
