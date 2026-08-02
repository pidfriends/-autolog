'use strict';

const APP_VERSION = '2.1';
const DB_NAME = 'autolog_v2_db';
const DB_VERSION = 1;
const STATE_STORE = 'state';
const ATTACHMENT_STORE = 'attachments';
const STATE_KEY = 'main';

const TYPE_META = {
  maintenance: { icon: '🔧', label: 'Manutenzione' },
  reminder: { icon: '🔔', label: 'Scadenza' },
  fuel: { icon: '⛽', label: 'Carburante' },
  tires: { icon: '🛞', label: 'Gomme' },
  document: { icon: '📎', label: 'Documento' }
};

const reminderIcons = {
  'Assicurazione': '🛡️', 'Bollo': '🏷️', 'Revisione': '✅', 'Tagliando': '🔧',
  'Cambio gomme': '🛞', 'Patente': '🪪', 'Altro': '🔔'
};

const initialState = () => ({
  version: APP_VERSION,
  vehicles: [
    { id: uid(), brand: 'Peugeot', model: '2008', year: 2018, fuel: 'Diesel', km: 0, plate: '', vin: '', notes: '', photoId: '', createdAt: nowIso(), updatedAt: nowIso() },
    { id: uid(), brand: 'Fiat', model: '600', year: 2005, fuel: 'Benzina', km: 0, plate: '', vin: '', notes: '', photoId: '', createdAt: nowIso(), updatedAt: nowIso() }
  ],
  maintenance: [],
  reminders: [],
  fuelEntries: [],
  tireEntries: [],
  documents: [],
  settings: {
    defaultReminderDays: 7,
    theme: 'system',
    notificationsEnabled: false,
    lastNotificationCheck: '',
    security: {
      enabled: false,
      passwordHash: '',
      passwordSalt: '',
      biometricEnabled: false,
      biometricCredentialId: '',
      biometricUserId: '',
      autoLockMinutes: 1
    },
    cloud: {
      url: '', anonKey: '', email: '', autoSync: false, lastSync: '', lastSyncDirection: ''
    }
  }
});

let state = initialState();
let idb = null;
let currentView = 'home';
let reminderFilter = 'open';
let currentForm = null;
let currentDetail = null;
let toastTimer = null;
let cloudSyncTimer = null;
let lastHiddenAt = 0;
let appUnlocked = false;
let garageQuery = '';
let garageSort = 'name';
let activityQuery = '';
let activityFilter = 'all';
let waitingServiceWorker = null;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id_' + Date.now().toString(36) + Math.random().toString(36).slice(2);
}
function nowIso() { return new Date().toISOString(); }
function esc(value = '') {
  return String(value).replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch]));
}
function currency(value = 0) {
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(Number(value) || 0);
}
function number(value = 0, digits = 0) {
  return new Intl.NumberFormat('it-IT', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(Number(value) || 0);
}
function localDate(value, withTime = false) {
  if (!value) return '—';
  const d = parseDate(value);
  if (Number.isNaN(d.getTime())) return esc(value);
  return new Intl.DateTimeFormat('it-IT', withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }).format(d);
}
function inputDateTime(value) {
  if (!value) return '';
  const d = parseDate(value);
  if (Number.isNaN(d.getTime())) return '';
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0,16);
}
function parseDate(value) {
  if (!value) return new Date(NaN);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(value + 'T12:00:00');
  return new Date(value);
}
function dateOnly(value) {
  const d = parseDate(value);
  if (Number.isNaN(d.getTime())) return '';
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0,10);
}
function addToDate(iso, recurrence) {
  const d = parseDate(iso);
  if (recurrence === 'monthly') d.setMonth(d.getMonth() + 1);
  if (recurrence === 'yearly') d.setFullYear(d.getFullYear() + 1);
  return d.toISOString();
}
function daysBetween(from, to) {
  return Math.ceil((parseDate(to).getTime() - parseDate(from).getTime()) / 86400000);
}
function vehicleById(id) { return state.vehicles.find(v => v.id === id); }
function vehicleLabel(id) {
  const v = vehicleById(id);
  return v ? `${v.brand} ${v.model}${v.plate ? ` · ${v.plate}` : ''}` : 'Veicolo non disponibile';
}
function sortByDateDesc(a, b) { return parseDate(b.date || b.createdAt).getTime() - parseDate(a.date || a.createdAt).getTime(); }
function isStandalone() { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; }
function supportsNotifications() { return 'Notification' in window && 'serviceWorker' in navigator; }
function canUseBiometric() { return !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext); }
function bytesToBase64Url(bytes) {
  let bin = ''; new Uint8Array(bytes).forEach(b => bin += String.fromCharCode(b));
  return btoa(bin).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function base64UrlToBytes(str) {
  str = str.replace(/-/g,'+').replace(/_/g,'/');
  while (str.length % 4) str += '=';
  return Uint8Array.from(atob(str), c => c.charCodeAt(0));
}
function randomBytes(length = 32) { const arr = new Uint8Array(length); crypto.getRandomValues(arr); return arr; }
function applyTheme(theme = state?.settings?.theme || 'system') {
  const resolved = theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}
function searchableActivityText(item) {
  return [item.label, item.type, item.workshop, item.station, item.brand, item.operation, item.notes, vehicleLabel(item.vehicleId)].filter(Boolean).join(' ').toLowerCase();
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE);
      if (!db.objectStoreNames.contains(ATTACHMENT_STORE)) db.createObjectStore(ATTACHMENT_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbGet(store, key) {
  return new Promise((resolve, reject) => {
    const req = idb.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbPut(store, value, key) {
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(store, 'readwrite');
    const req = key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbDelete(store, key) {
  return new Promise((resolve, reject) => {
    const req = idb.transaction(store, 'readwrite').objectStore(store).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
function idbGetAll(store) {
  return new Promise((resolve, reject) => {
    const req = idb.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
function idbClear(store) {
  return new Promise((resolve, reject) => {
    const req = idb.transaction(store, 'readwrite').objectStore(store).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function loadState() {
  idb = await openDatabase();
  let saved = await idbGet(STATE_STORE, STATE_KEY);
  if (!saved) saved = migrateLegacyState();
  state = normalizeState(saved || initialState());
  await persistState(false);
}

function migrateLegacyState() {
  try {
    const legacy = JSON.parse(localStorage.getItem('autolog_db') || 'null');
    if (!legacy || !Array.isArray(legacy.vehicles)) return null;
    const migrated = initialState();
    migrated.vehicles = legacy.vehicles.map(v => ({
      id: v.id || uid(), brand: v.brand || '', model: v.model || '', year: Number(v.year) || '', fuel: v.fuel || '',
      km: Number(v.km) || 0, plate: v.plate || '', vin: '', notes: '', photoId: '', createdAt: nowIso(), updatedAt: nowIso()
    }));
    migrated.maintenance = (legacy.logs || []).filter(l => !['Assicurazione','Bollo','Revisione'].includes(l.type)).map(l => ({
      id: l.id || uid(), vehicleId: l.vehicleId, type: l.type || 'Altro', date: l.date || dateOnly(nowIso()), km: Number(l.km)||0,
      cost: Number(l.cost)||0, workshop: l.workshop || '', notes: '', nextDueAt: '', nextDueKm: 0, attachmentIds: [], createdAt: nowIso(), updatedAt: nowIso()
    }));
    migrated.reminders = (legacy.logs || []).filter(l => ['Assicurazione','Bollo','Revisione'].includes(l.type)).map(l => ({
      id: uid(), vehicleId: l.vehicleId, type: l.type, title: l.type, dueAt: new Date(`${l.date}T09:00:00`).toISOString(),
      notifyAt: new Date(`${l.date}T09:00:00`).toISOString(), recurrence: l.type === 'Revisione' ? 'none' : 'yearly',
      cost: Number(l.cost)||0, notes: l.workshop || '', done: false, lastNotifiedAt: '', createdAt: nowIso(), updatedAt: nowIso()
    }));
    return migrated;
  } catch { return null; }
}

function normalizeState(raw) {
  const base = initialState();
  const out = { ...base, ...raw };
  out.vehicles = Array.isArray(raw?.vehicles) ? raw.vehicles : base.vehicles;
  out.maintenance = Array.isArray(raw?.maintenance) ? raw.maintenance : [];
  out.reminders = Array.isArray(raw?.reminders) ? raw.reminders : [];
  out.fuelEntries = Array.isArray(raw?.fuelEntries) ? raw.fuelEntries : [];
  out.tireEntries = Array.isArray(raw?.tireEntries) ? raw.tireEntries : [];
  out.documents = Array.isArray(raw?.documents) ? raw.documents : [];
  out.settings = {
    ...base.settings,
    ...(raw?.settings || {}),
    security: { ...base.settings.security, ...(raw?.settings?.security || {}) },
    cloud: { ...base.settings.cloud, ...(raw?.settings?.cloud || {}) }
  };
  out.version = APP_VERSION;
  return out;
}

async function persistState(render = true) {
  await idbPut(STATE_STORE, state, STATE_KEY);
  try { localStorage.setItem('autolog_v2_shadow', JSON.stringify(state)); } catch {}
  if (render) renderAll();
  if (state.settings.cloud.autoSync && cloudToken()) scheduleCloudUpload();
}

async function saveAttachment(file, context = {}) {
  const item = {
    id: uid(), name: file.name || 'allegato', type: file.type || 'application/octet-stream', size: file.size || 0,
    blob: file, createdAt: nowIso(), ...context
  };
  await idbPut(ATTACHMENT_STORE, item);
  return item.id;
}
async function getAttachment(id) { return id ? idbGet(ATTACHMENT_STORE, id) : null; }
async function removeAttachment(id) { if (id) await idbDelete(ATTACHMENT_STORE, id); }

function toast(message, duration = 2600) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
}

function emptyCard(title, text) {
  return `<div class="empty-card"><strong>${esc(title)}</strong><p>${esc(text)}</p></div>`;
}

function vehicleOptions(selected = '') {
  if (!state.vehicles.length) return '<option value="">Prima aggiungi un veicolo</option>';
  return state.vehicles.map(v => `<option value="${esc(v.id)}" ${v.id === selected ? 'selected' : ''}>${esc(v.brand)} ${esc(v.model)}${v.plate ? ` · ${esc(v.plate)}` : ''}</option>`).join('');
}

function renderAll() {
  renderHome();
  renderGarage();
  renderReminders();
  renderMore();
  updateHeaderBadge();
}

function renderHome() {
  $('#stat-vehicles').textContent = state.vehicles.length;
  const year = new Date().getFullYear();
  const yearCost = expenseItems().filter(x => parseDate(x.date).getFullYear() === year).reduce((sum, x) => sum + x.cost, 0);
  $('#stat-year-cost').textContent = currency(yearCost).replace(',00','');
  const urgent = state.reminders.filter(r => !r.done && reminderStatus(r).rank <= 1).length;
  $('#stat-urgent').textContent = urgent;

  const upcoming = state.reminders
    .filter(r => !r.done)
    .sort((a,b) => parseDate(a.dueAt).getTime() - parseDate(b.dueAt).getTime())
    .slice(0,4);
  $('#home-reminders').innerHTML = upcoming.length ? upcoming.map(renderReminderCard).join('') : emptyCard('Nessuna scadenza', 'Aggiungi un avviso per bollo, assicurazione, revisione o qualsiasi altra data.');

  const recent = activityItems().slice(0,5);
  $('#home-recent').innerHTML = recent.length ? recent.map(renderActivityCard).join('') : emptyCard('Nessuna attività', 'Registra la prima manutenzione, un rifornimento o un cambio gomme.');
}

function renderGarage() {
  const list = $('#garage-list');
  if (!state.vehicles.length) {
    list.innerHTML = emptyCard('Garage vuoto', 'Aggiungi il primo veicolo per iniziare a registrare scadenze e manutenzioni.');
    return;
  }
  let vehicles = state.vehicles.filter(v => [v.brand,v.model,v.plate,v.fuel,v.year].join(' ').toLowerCase().includes(garageQuery));
  vehicles.sort((a,b) => garageSort === 'km' ? Number(b.km)-Number(a.km) : garageSort === 'recent' ? parseDate(b.updatedAt)-parseDate(a.updatedAt) : `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`,'it'));
  if (!vehicles.length) { list.innerHTML = emptyCard('Nessun veicolo trovato','Prova a cambiare la ricerca.'); return; }
  list.innerHTML = vehicles.map(v => {
    const maintenance = state.maintenance.filter(x => x.vehicleId === v.id);
    const fuel = state.fuelEntries.filter(x => x.vehicleId === v.id);
    const tires = state.tireEntries.filter(x => x.vehicleId === v.id);
    const spent = [...maintenance, ...fuel, ...tires].reduce((sum,x) => sum + (Number(x.cost)||0),0);
    const next = state.reminders.filter(r => r.vehicleId === v.id && !r.done).sort((a,b)=>parseDate(a.dueAt)-parseDate(b.dueAt))[0];
    return `<article class="vehicle-card">
      <div class="vehicle-top">
        <div class="vehicle-photo" data-vehicle-photo="${esc(v.id)}">🚗</div>
        <div class="vehicle-name">
          <h3>${esc(v.brand)} ${esc(v.model)}</h3>
          <p>${esc(v.year || 'Anno non indicato')} · ${esc(v.fuel || 'Alimentazione non indicata')}</p>
          ${v.plate ? `<span class="plate">${esc(v.plate.toUpperCase())}</span>` : ''}
        </div>
      </div>
      <div class="vehicle-meta-grid">
        <div class="vehicle-meta"><span>Chilometri</span><strong>${number(v.km)} km</strong></div>
        <div class="vehicle-meta"><span>Spesa</span><strong>${currency(spent)}</strong></div>
        <div class="vehicle-meta"><span>Prossima</span><strong>${next ? localDate(next.dueAt) : 'Nessuna'}</strong></div>
      </div>
      <div class="card-actions">
        <button class="card-action primary" type="button" data-vehicle-detail="${esc(v.id)}">Storico</button>
        <button class="card-action" type="button" data-open-form="vehicle" data-edit-id="${esc(v.id)}">Modifica</button>
        <button class="card-action danger" type="button" data-delete-vehicle="${esc(v.id)}">Elimina</button>
      </div>
    </article>`;
  }).join('');
  hydrateVehiclePhotos();
}

function activityItems() {
  return [
    ...state.maintenance.map(x => ({...x, kind:'maintenance', label:x.type, icon:'🔧'})),
    ...state.fuelEntries.map(x => ({...x, kind:'fuel', label:'Rifornimento', icon:'⛽'})),
    ...state.tireEntries.map(x => ({...x, kind:'tires', label:`Gomme ${x.season || ''}`.trim(), icon:'🛞'}))
  ].sort(sortByDateDesc);
}

function renderActivityCard(item) {
  let subtitle = vehicleLabel(item.vehicleId);
  if (item.kind === 'maintenance' && item.workshop) subtitle += ` · ${item.workshop}`;
  if (item.kind === 'fuel') subtitle += ` · ${number(item.liters,1)} L`;
  if (item.kind === 'tires' && item.brand) subtitle += ` · ${item.brand}`;
  return `<button class="list-card" type="button" data-open-form="${esc(item.kind)}" data-edit-id="${esc(item.id)}" style="width:100%;text-align:left">
    <span class="list-icon">${item.icon}</span>
    <span class="list-main"><span class="list-title-row"><strong>${esc(item.label)}</strong><span class="list-value">${currency(item.cost)}</span></span><p>${esc(subtitle)} · ${localDate(item.date)}</p></span>
  </button>`;
}

function reminderStatus(reminder) {
  if (reminder.done) return { key:'done', label:'Completato', rank:5 };
  const days = daysBetween(new Date(), reminder.dueAt);
  if (days < 0) return { key:'overdue', label:`Scaduto da ${Math.abs(days)} g`, rank:0 };
  if (days === 0) return { key:'urgent', label:'Scade oggi', rank:1 };
  if (days <= 7) return { key:'urgent', label:`Tra ${days} g`, rank:1 };
  if (days <= 30) return { key:'soon', label:`Tra ${days} g`, rank:2 };
  return { key:'ok', label:localDate(reminder.dueAt), rank:3 };
}

function renderReminderCard(r) {
  const status = reminderStatus(r);
  const icon = reminderIcons[r.type] || '🔔';
  const title = r.title || r.type || 'Scadenza';
  return `<article class="reminder-card status-${status.key}">
    <div class="reminder-head">
      <div class="reminder-icon">${icon}</div>
      <div class="reminder-content"><h3>${esc(title)}</h3><p>${esc(vehicleLabel(r.vehicleId))}<br>Scadenza: ${localDate(r.dueAt, true)}${r.notifyAt ? `<br>Avviso: ${localDate(r.notifyAt,true)}` : ''}</p></div>
      <span class="status-pill ${status.key}">${esc(status.label)}</span>
    </div>
    <div class="reminder-actions">
      ${r.done ? `<button class="card-action" type="button" data-reopen-reminder="${esc(r.id)}">Riapri</button>` : `<button class="card-action primary" type="button" data-complete-reminder="${esc(r.id)}">Fatto</button>`}
      <button class="card-action" type="button" data-calendar-reminder="${esc(r.id)}">Calendario</button>
      <button class="card-action" type="button" data-open-form="reminder" data-edit-id="${esc(r.id)}">Modifica</button>
    </div>
  </article>`;
}

function renderReminders() {
  renderNotificationSetup();
  let items = [...state.reminders];
  if (reminderFilter === 'open') items = items.filter(r => !r.done);
  if (reminderFilter === 'done') items = items.filter(r => r.done);
  items.sort((a,b) => a.done === b.done ? parseDate(a.dueAt)-parseDate(b.dueAt) : Number(a.done)-Number(b.done));
  $('#reminders-list').innerHTML = items.length ? items.map(renderReminderCard).join('') : emptyCard('Nessun avviso', reminderFilter === 'done' ? 'Non ci sono scadenze completate.' : 'Aggiungi una scadenza e scegli il giorno e l’ora dell’avviso.');
}

function renderNotificationSetup() {
  const el = $('#notification-setup-card');
  if (!supportsNotifications()) {
    el.innerHTML = `<h3>Notifiche non disponibili</h3><p>Puoi comunque aggiungere ogni scadenza al Calendario iPhone per ricevere l’avviso anche ad app chiusa.</p>`;
    return;
  }
  const permission = Notification.permission;
  if (permission === 'granted') {
    el.innerHTML = `<h3>✅ Notifiche abilitate</h3><p>AutoLog mostra gli avvisi quando l’app è attiva. Il pulsante Calendario garantisce l’avviso nativo anche quando l’app è chiusa.</p><div class="info-actions"><button class="small-button secondary" type="button" id="test-notification-btn">Prova notifica</button></div>`;
  } else if (permission === 'denied') {
    el.innerHTML = `<h3>Notifiche bloccate</h3><p>Apri Impostazioni iPhone → Notifiche → AutoLog per riattivarle. Puoi sempre usare “Calendario”.</p>`;
  } else {
    el.innerHTML = `<h3>Attiva gli avvisi</h3><p>${isStandalone() ? 'Consenti ad AutoLog di mostrare notifiche.' : 'Prima aggiungi AutoLog alla schermata Home, poi riaprila dall’icona e attiva le notifiche.'}</p><div class="info-actions"><button class="small-button primary" type="button" id="enable-notifications-btn" ${isStandalone() ? '' : 'disabled'}>Attiva notifiche</button></div>`;
  }
}

function updateHeaderBadge() {
  const count = state.reminders.filter(r => !r.done && reminderStatus(r).rank <= 1).length;
  const badge = $('#header-alert-count');
  badge.textContent = count;
  badge.classList.toggle('hidden', !count);
  if ('setAppBadge' in navigator) {
    if (count) navigator.setAppBadge(count).catch(()=>{}); else navigator.clearAppBadge().catch(()=>{});
  }
}

async function hydrateVehiclePhotos() {
  for (const el of $$('[data-vehicle-photo]')) {
    const v = vehicleById(el.dataset.vehiclePhoto);
    if (!v?.photoId) continue;
    const att = await getAttachment(v.photoId);
    if (!att?.blob) continue;
    const url = URL.createObjectURL(att.blob);
    el.innerHTML = `<img src="${url}" alt="Foto ${esc(v.brand)} ${esc(v.model)}">`;
  }
}

function expenseItems() {
  return [
    ...state.maintenance.map(x => ({ date:x.date, cost:Number(x.cost)||0, category:'Manutenzione' })),
    ...state.fuelEntries.map(x => ({ date:x.date, cost:Number(x.cost)||0, category:'Carburante' })),
    ...state.tireEntries.map(x => ({ date:x.date, cost:Number(x.cost)||0, category:'Gomme' }))
  ];
}

function renderMore() {
  renderActivityArchive();
  renderExpenseCharts();
  renderFuelSummary();
  renderDocuments();
  renderCloudPanel();
  renderSecurityPanel();
  renderPreferencesPanel();
}

function renderActivityArchive() {
  const el = $('#activity-archive');
  if (!el) return;
  let items = activityItems();
  if (activityFilter !== 'all') items = items.filter(x => x.kind === activityFilter);
  if (activityQuery) items = items.filter(x => searchableActivityText(x).includes(activityQuery));
  el.innerHTML = items.length ? items.map(renderActivityCard).join('') : emptyCard('Nessun risultato','Modifica la ricerca o il filtro selezionato.');
}

function renderExpenseCharts() {
  const expenses = expenseItems();
  const total = expenses.reduce((s,x)=>s+x.cost,0);
  const thisYear = new Date().getFullYear();
  const yearTotal = expenses.filter(x=>parseDate(x.date).getFullYear()===thisYear).reduce((s,x)=>s+x.cost,0);
  $('#expense-summary').innerHTML = `<div class="mini-stat"><span>Spesa totale</span><strong>${currency(total)}</strong></div><div class="mini-stat"><span>Anno ${thisYear}</span><strong>${currency(yearTotal)}</strong></div>`;

  const months = [];
  const now = new Date();
  for (let i=11;i>=0;i--) {
    const d = new Date(now.getFullYear(), now.getMonth()-i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const value = expenses.filter(x => dateOnly(x.date).startsWith(key)).reduce((s,x)=>s+x.cost,0);
    months.push({ label:new Intl.DateTimeFormat('it-IT',{month:'short'}).format(d).replace('.',''), value });
  }
  const max = Math.max(...months.map(x=>x.value),1);
  $('#expense-chart').innerHTML = `<h3 class="chart-title">Ultimi 12 mesi</h3><div class="bar-chart">${months.map(m=>`<div class="bar-item"><span class="bar-value">${m.value ? Math.round(m.value) : ''}</span><div class="bar" style="height:${Math.max(2,(m.value/max)*100)}%"></div><span class="bar-label">${esc(m.label)}</span></div>`).join('')}</div>`;

  const categories = ['Manutenzione','Carburante','Gomme'].map(name => ({name, value:expenses.filter(x=>x.category===name).reduce((s,x)=>s+x.cost,0)}));
  const catMax = Math.max(...categories.map(x=>x.value),1);
  $('#category-chart').innerHTML = `<h3 class="chart-title">Per categoria</h3>${categories.map(c=>`<div class="category-row"><span>${esc(c.name)}</span><div class="category-track"><div class="category-fill" style="width:${(c.value/catMax)*100}%"></div></div><strong>${currency(c.value)}</strong></div>`).join('')}`;
}

function calculateFuelStats(vehicleId = '') {
  const entries = state.fuelEntries.filter(x=>!vehicleId || x.vehicleId===vehicleId).sort((a,b)=>Number(a.km)-Number(b.km));
  let distance = 0, liters = 0;
  const full = entries.filter(x=>x.fullTank && Number(x.km)>0 && Number(x.liters)>0);
  for (let i=1;i<full.length;i++) {
    const d = Number(full[i].km)-Number(full[i-1].km);
    if (d>0) { distance += d; liters += Number(full[i].liters); }
  }
  return { entries:entries.length, spent:entries.reduce((s,x)=>s+(Number(x.cost)||0),0), distance, liters, l100:distance ? liters/distance*100 : 0, kmL:liters ? distance/liters : 0 };
}

function renderFuelSummary() {
  const panel = $('#fuel-summary');
  if (!state.fuelEntries.length) {
    panel.innerHTML = `${emptyCard('Nessun rifornimento', 'Registra almeno due pieni completi per calcolare i consumi reali.')}<button class="wide-button secondary" type="button" data-open-form="fuel" style="margin-top:10px">＋ Registra rifornimento</button>`;
    return;
  }
  panel.innerHTML = state.vehicles.map(v => {
    const s = calculateFuelStats(v.id);
    return `<div class="list-card" style="margin-bottom:9px"><span class="list-icon">⛽</span><span class="list-main"><strong>${esc(v.brand)} ${esc(v.model)}</strong><p>${s.entries} rifornimenti · ${currency(s.spent)}${s.distance ? ` · ${number(s.l100,1)} L/100 km (${number(s.kmL,1)} km/L)` : ' · servono due pieni completi'}</p></span></div>`;
  }).join('');
}

function renderDocuments() {
  const list = $('#documents-list');
  const docs = [...state.documents].sort(sortByDateDesc);
  const linked = [
    ...state.maintenance.filter(x=>(x.attachmentIds||[]).length).map(x=>({...x,recordType:'maintenance',recordTitle:x.type,recordIcon:'🔧'})),
    ...state.fuelEntries.filter(x=>(x.attachmentIds||[]).length).map(x=>({...x,recordType:'fuel',recordTitle:'Rifornimento',recordIcon:'⛽'})),
    ...state.tireEntries.filter(x=>(x.attachmentIds||[]).length).map(x=>({...x,recordType:'tires',recordTitle:`Gomme ${x.season||''}`.trim(),recordIcon:'🛞'}))
  ].sort(sortByDateDesc);
  const standalone = docs.map(d => `<article class="document-card"><div class="list-card" style="padding:0;border:0;box-shadow:none"><span class="list-icon">📎</span><span class="list-main"><strong>${esc(d.title)}</strong><p>${esc(vehicleLabel(d.vehicleId))} · ${localDate(d.date)} · ${d.attachmentIds?.length || 0} file</p></span></div><div class="card-actions two" style="margin-top:12px"><button class="card-action primary" type="button" data-view-document="${esc(d.id)}">Apri</button><button class="card-action danger" type="button" data-delete-document="${esc(d.id)}">Elimina</button></div></article>`).join('');
  const linkedHtml = linked.map(d => `<article class="document-card"><div class="list-card" style="padding:0;border:0;box-shadow:none"><span class="list-icon">${d.recordIcon}</span><span class="list-main"><strong>${esc(d.recordTitle)}</strong><p>${esc(vehicleLabel(d.vehicleId))} · ${localDate(d.date)} · ${d.attachmentIds.length} file</p></span></div><div class="card-actions two" style="margin-top:12px"><button class="card-action primary" type="button" data-view-record-attachments="${esc(d.recordType)}" data-record-id="${esc(d.id)}">Apri allegati</button><button class="card-action" type="button" data-open-form="${esc(d.recordType)}" data-edit-id="${esc(d.id)}">Modifica</button></div></article>`).join('');
  list.innerHTML = (docs.length || linked.length)
    ? `${docs.length?`<div class="section-kicker" style="margin:4px 2px 8px">DOCUMENTI</div>${standalone}`:''}${linked.length?`<div class="section-kicker" style="margin:16px 2px 8px">ALLEGATI ATTIVITÀ</div>${linkedHtml}`:''}`
    : emptyCard('Nessun documento', 'Carica foto di fatture, ricevute, libretti o altri documenti.');
}

function formShell(fields, submitLabel='Salva', dangerLabel='Annulla') {
  return `${fields}<div class="form-actions"><button class="wide-button secondary" type="button" data-close-form>${esc(dangerLabel)}</button><button class="wide-button primary" type="submit">${esc(submitLabel)}</button></div><p id="form-message" class="form-message"></p>`;
}

function openForm(type, editId = '') {
  currentForm = { type, editId };
  const modal = $('#form-modal');
  const form = $('#dynamic-form');
  $('#modal-kicker').textContent = editId ? 'MODIFICA' : 'NUOVO';
  $('#modal-title').textContent = formTitle(type, editId);
  form.dataset.formType = type;
  form.dataset.editId = editId;
  form.innerHTML = buildForm(type, editId);
  if (editId && type !== 'vehicle') {
    form.insertAdjacentHTML('beforeend', `<button class="wide-button danger" type="button" data-delete-record="${esc(type)}" data-record-id="${esc(editId)}" style="margin-top:10px">Elimina elemento</button>`);
  }
  $('#modal-backdrop').classList.remove('hidden');
  modal.classList.remove('hidden');
  modal.scrollTop = 0;
  document.body.style.overflow = 'hidden';
}

function closeForm() {
  currentForm = null;
  $('#form-modal').classList.add('hidden');
  $('#modal-backdrop').classList.add('hidden');
  document.body.style.overflow = '';
}

function formTitle(type, editId) {
  const labels = { vehicle:'Veicolo', maintenance:'Manutenzione', reminder:'Avviso', fuel:'Rifornimento', tires:'Cambio gomme', document:'Documento' };
  return `${editId ? 'Modifica' : 'Aggiungi'} ${labels[type] || 'elemento'}`;
}

function buildForm(type, editId) {
  if (type === 'vehicle') return vehicleForm(editId);
  if (type === 'maintenance') return maintenanceForm(editId);
  if (type === 'reminder') return reminderForm(editId);
  if (type === 'fuel') return fuelForm(editId);
  if (type === 'tires') return tiresForm(editId);
  if (type === 'document') return documentForm(editId);
  return emptyCard('Modulo non disponibile','');
}

function vehicleForm(id) {
  const v = state.vehicles.find(x=>x.id===id) || {};
  return formShell(`<div class="form-grid">
    <div class="field"><label>Marca *</label><input name="brand" required value="${esc(v.brand||'')}" placeholder="Peugeot"></div>
    <div class="field"><label>Modello *</label><input name="model" required value="${esc(v.model||'')}" placeholder="2008"></div>
    <div class="field"><label>Anno</label><input name="year" type="number" min="1900" max="2100" value="${esc(v.year||'')}"></div>
    <div class="field"><label>Km attuali</label><input name="km" type="number" min="0" value="${esc(v.km||'')}"></div>
    <div class="field"><label>Alimentazione</label><select name="fuel">${['Benzina','Diesel','GPL / Metano','Ibrida','Elettrica','Altro'].map(x=>`<option ${v.fuel===x?'selected':''}>${x}</option>`).join('')}</select></div>
    <div class="field"><label>Targa</label><input name="plate" maxlength="12" value="${esc(v.plate||'')}" placeholder="AB123CD"></div>
    <div class="field full"><label>Numero telaio (VIN)</label><input name="vin" value="${esc(v.vin||'')}"></div>
    <div class="field full"><label>Foto veicolo</label><input name="photo" type="file" accept="image/*"><small>La nuova foto sostituisce quella precedente.</small></div>
    <div class="field full"><label>Note</label><textarea name="notes">${esc(v.notes||'')}</textarea></div>
  </div>`, id ? 'Salva modifiche' : 'Aggiungi auto');
}

function maintenanceForm(id) {
  const x = state.maintenance.find(x=>x.id===id) || { date:dateOnly(nowIso()) };
  return formShell(`<div class="form-grid">
    <div class="field full"><label>Veicolo *</label><select name="vehicleId" required>${vehicleOptions(x.vehicleId)}</select></div>
    <div class="field"><label>Intervento *</label><select name="type">${['Tagliando','Cambio olio e filtri','Freni / pasticche','Batteria','Distribuzione','Climatizzatore','Riparazione','Revisione','Altro'].map(v=>`<option ${x.type===v?'selected':''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>Data *</label><input name="date" type="date" required value="${esc(dateOnly(x.date)||dateOnly(nowIso()))}"></div>
    <div class="field"><label>Chilometri</label><input name="km" type="number" min="0" value="${esc(x.km||'')}"></div>
    <div class="field"><label>Costo €</label><input name="cost" type="number" step="0.01" min="0" value="${esc(x.cost||'')}"></div>
    <div class="field full"><label>Officina</label><input name="workshop" value="${esc(x.workshop||'')}"></div>
    <div class="field"><label>Prossima scadenza</label><input name="nextDueAt" type="date" value="${esc(dateOnly(x.nextDueAt))}"></div>
    <div class="field"><label>Prossimi km</label><input name="nextDueKm" type="number" min="0" value="${esc(x.nextDueKm||'')}"></div>
    <div class="field full"><label>Fatture o foto</label><input name="attachments" type="file" multiple accept="image/*,application/pdf"></div>
    <div class="field full"><label>Note</label><textarea name="notes">${esc(x.notes||'')}</textarea></div>
  </div>`, id ? 'Salva modifiche' : 'Salva manutenzione');
}

function defaultReminderTimes() {
  const due = new Date(); due.setDate(due.getDate()+30); due.setHours(9,0,0,0);
  const notify = new Date(due); notify.setDate(notify.getDate()-(Number(state.settings.defaultReminderDays)||7));
  return { dueAt:due.toISOString(), notifyAt:notify.toISOString() };
}

function reminderForm(id) {
  const def = defaultReminderTimes();
  const r = state.reminders.find(x=>x.id===id) || { type:'Assicurazione', dueAt:def.dueAt, notifyAt:def.notifyAt, recurrence:'yearly', done:false };
  return formShell(`<div class="form-grid">
    <div class="field full"><label>Veicolo *</label><select name="vehicleId" required>${vehicleOptions(r.vehicleId)}</select></div>
    <div class="field"><label>Tipo *</label><select name="type">${['Assicurazione','Bollo','Revisione','Tagliando','Cambio gomme','Patente','Altro'].map(v=>`<option ${r.type===v?'selected':''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>Titolo personalizzato</label><input name="title" value="${esc(r.title||'')}" placeholder="Es. Rinnovo RC Auto"></div>
    <div class="field full"><label>Data e ora scadenza *</label><input name="dueAt" type="datetime-local" required value="${esc(inputDateTime(r.dueAt))}"></div>
    <div class="field full"><label>Quando vuoi essere avvisato *</label><input name="notifyAt" type="datetime-local" required value="${esc(inputDateTime(r.notifyAt))}"><small>Scegli liberamente giorno e ora. Per ricevere l’avviso con app chiusa usa anche “Calendario iPhone”.</small></div>
    <div class="field"><label>Ripetizione</label><select name="recurrence"><option value="none" ${r.recurrence==='none'?'selected':''}>Nessuna</option><option value="monthly" ${r.recurrence==='monthly'?'selected':''}>Ogni mese</option><option value="yearly" ${r.recurrence==='yearly'?'selected':''}>Ogni anno</option></select></div>
    <div class="field"><label>Costo previsto €</label><input name="cost" type="number" min="0" step="0.01" value="${esc(r.cost||'')}"></div>
    <div class="field full"><label>Note</label><textarea name="notes">${esc(r.notes||'')}</textarea></div>
    ${id ? `<div class="checkbox-field full"><input id="reminder-done" name="done" type="checkbox" ${r.done?'checked':''}><label for="reminder-done">Segna come completato</label></div>` : ''}
  </div>`, id ? 'Salva modifiche' : 'Crea avviso');
}

function fuelForm(id) {
  const x = state.fuelEntries.find(x=>x.id===id) || { date:dateOnly(nowIso()), fullTank:true };
  return formShell(`<div class="form-grid">
    <div class="field full"><label>Veicolo *</label><select name="vehicleId" required>${vehicleOptions(x.vehicleId)}</select></div>
    <div class="field"><label>Data *</label><input name="date" type="date" required value="${esc(dateOnly(x.date)||dateOnly(nowIso()))}"></div>
    <div class="field"><label>Chilometri *</label><input name="km" type="number" min="0" required value="${esc(x.km||'')}"></div>
    <div class="field"><label>Litri *</label><input name="liters" type="number" min="0" step="0.01" required value="${esc(x.liters||'')}"></div>
    <div class="field"><label>Costo totale € *</label><input name="cost" type="number" min="0" step="0.01" required value="${esc(x.cost||'')}"></div>
    <div class="field"><label>Prezzo al litro</label><input name="pricePerLiter" type="number" min="0" step="0.001" value="${esc(x.pricePerLiter||'')}"></div>
    <div class="field"><label>Distributore</label><input name="station" value="${esc(x.station||'')}"></div>
    <div class="checkbox-field full"><input id="full-tank" name="fullTank" type="checkbox" ${x.fullTank?'checked':''}><label for="full-tank">Pieno completo</label></div>
    <div class="field full"><label>Ricevuta</label><input name="attachments" type="file" multiple accept="image/*,application/pdf"></div>
    <div class="field full"><label>Note</label><textarea name="notes">${esc(x.notes||'')}</textarea></div>
  </div>`, id ? 'Salva modifiche' : 'Salva rifornimento');
}

function tiresForm(id) {
  const x = state.tireEntries.find(x=>x.id===id) || { date:dateOnly(nowIso()), season:'Estive' };
  return formShell(`<div class="form-grid">
    <div class="field full"><label>Veicolo *</label><select name="vehicleId" required>${vehicleOptions(x.vehicleId)}</select></div>
    <div class="field"><label>Data *</label><input name="date" type="date" required value="${esc(dateOnly(x.date)||dateOnly(nowIso()))}"></div>
    <div class="field"><label>Chilometri</label><input name="km" type="number" min="0" value="${esc(x.km||'')}"></div>
    <div class="field"><label>Stagione</label><select name="season">${['Estive','Invernali','Quattro stagioni'].map(v=>`<option ${x.season===v?'selected':''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>Operazione</label><select name="operation">${['Montaggio','Smontaggio / deposito','Acquisto','Inversione','Riparazione'].map(v=>`<option ${x.operation===v?'selected':''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>Marca e modello</label><input name="brand" value="${esc(x.brand||'')}"></div>
    <div class="field"><label>Misura</label><input name="size" value="${esc(x.size||'')}" placeholder="205/55 R16"></div>
    <div class="field"><label>Costo €</label><input name="cost" type="number" min="0" step="0.01" value="${esc(x.cost||'')}"></div>
    <div class="field"><label>Deposito</label><input name="storage" value="${esc(x.storage||'')}" placeholder="Gommista / garage"></div>
    <div class="field full"><label>Foto o ricevuta</label><input name="attachments" type="file" multiple accept="image/*,application/pdf"></div>
    <div class="field full"><label>Note</label><textarea name="notes">${esc(x.notes||'')}</textarea></div>
  </div>`, id ? 'Salva modifiche' : 'Salva cambio gomme');
}

function documentForm(id) {
  const x = state.documents.find(x=>x.id===id) || { date:dateOnly(nowIso()) };
  return formShell(`<div class="form-grid">
    <div class="field full"><label>Veicolo *</label><select name="vehicleId" required>${vehicleOptions(x.vehicleId)}</select></div>
    <div class="field full"><label>Titolo *</label><input name="title" required value="${esc(x.title||'')}" placeholder="Es. Fattura tagliando"></div>
    <div class="field"><label>Categoria</label><select name="category">${['Fattura','Ricevuta','Libretto','Assicurazione','Revisione','Foto','Altro'].map(v=>`<option ${x.category===v?'selected':''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>Data</label><input name="date" type="date" value="${esc(dateOnly(x.date)||dateOnly(nowIso()))}"></div>
    <div class="field full"><label>File *</label><input name="attachments" type="file" ${id?'':'required'} multiple accept="image/*,application/pdf"><small>Puoi caricare foto o PDF. In modifica, i nuovi file si aggiungono ai precedenti.</small></div>
    <div class="field full"><label>Note</label><textarea name="notes">${esc(x.notes||'')}</textarea></div>
  </div>`, id ? 'Salva modifiche' : 'Salva documento');
}

async function handleFormSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const type = form.dataset.formType;
  const editId = form.dataset.editId;
  if (!state.vehicles.length && type !== 'vehicle') {
    $('#form-message').textContent = 'Prima aggiungi un veicolo.';
    return;
  }
  const fd = new FormData(form);
  const files = [...form.querySelectorAll('input[type=file]')].flatMap(input => [...input.files]);
  try {
    if (type === 'vehicle') await saveVehicle(fd, editId, files);
    if (type === 'maintenance') await saveMaintenance(fd, editId, files);
    if (type === 'reminder') await saveReminder(fd, editId);
    if (type === 'fuel') await saveFuel(fd, editId, files);
    if (type === 'tires') await saveTires(fd, editId, files);
    if (type === 'document') await saveDocument(fd, editId, files);
    closeForm();
    await persistState();
    toast(editId ? 'Modifiche salvate' : 'Elemento aggiunto');
  } catch (err) {
    console.error(err);
    $('#form-message').textContent = err.message || 'Non è stato possibile salvare.';
  }
}

async function saveVehicle(fd, id, files) {
  const existing = state.vehicles.find(x=>x.id===id);
  let photoId = existing?.photoId || '';
  const photo = files[0];
  if (photo) {
    const newPhotoId = await saveAttachment(photo, { kind:'vehicle-photo', vehicleId:id || '' });
    if (photoId) await removeAttachment(photoId);
    photoId = newPhotoId;
  }
  const data = {
    id: id || uid(), brand:String(fd.get('brand')||'').trim(), model:String(fd.get('model')||'').trim(),
    year:Number(fd.get('year'))||'', km:Number(fd.get('km'))||0, fuel:String(fd.get('fuel')||''),
    plate:String(fd.get('plate')||'').trim().toUpperCase(), vin:String(fd.get('vin')||'').trim(), notes:String(fd.get('notes')||'').trim(),
    photoId, createdAt:existing?.createdAt || nowIso(), updatedAt:nowIso()
  };
  if (!data.brand || !data.model) throw new Error('Marca e modello sono obbligatori.');
  if (existing) Object.assign(existing, data); else state.vehicles.push(data);
}

async function filesToAttachmentIds(files, context) {
  const ids = [];
  for (const file of files) ids.push(await saveAttachment(file, context));
  return ids;
}

async function saveMaintenance(fd, id, files) {
  const existing = state.maintenance.find(x=>x.id===id);
  const attachmentIds = [...(existing?.attachmentIds || []), ...(await filesToAttachmentIds(files, {kind:'maintenance', recordId:id||''}))];
  const data = {
    id:id||uid(), vehicleId:String(fd.get('vehicleId')), type:String(fd.get('type')), date:String(fd.get('date')),
    km:Number(fd.get('km'))||0, cost:Number(fd.get('cost'))||0, workshop:String(fd.get('workshop')||'').trim(),
    notes:String(fd.get('notes')||'').trim(), nextDueAt:String(fd.get('nextDueAt')||''), nextDueKm:Number(fd.get('nextDueKm'))||0,
    attachmentIds, createdAt:existing?.createdAt||nowIso(), updatedAt:nowIso()
  };
  if (existing) Object.assign(existing,data); else state.maintenance.unshift(data);
  updateVehicleKm(data.vehicleId,data.km);
  if (!existing && data.nextDueAt) {
    const due = new Date(`${data.nextDueAt}T09:00:00`);
    const notify = new Date(due); notify.setDate(notify.getDate()-(Number(state.settings.defaultReminderDays)||7));
    state.reminders.push({ id:uid(), vehicleId:data.vehicleId, type:'Tagliando', title:`Prossimo ${data.type}`, dueAt:due.toISOString(), notifyAt:notify.toISOString(), recurrence:'none', cost:0, notes:'Creato dalla manutenzione registrata', done:false, lastNotifiedAt:'', createdAt:nowIso(), updatedAt:nowIso() });
  }
}

async function saveReminder(fd,id) {
  const existing = state.reminders.find(x=>x.id===id);
  const dueAt = new Date(String(fd.get('dueAt'))).toISOString();
  const notifyAt = new Date(String(fd.get('notifyAt'))).toISOString();
  const data = {
    id:id||uid(), vehicleId:String(fd.get('vehicleId')), type:String(fd.get('type')), title:String(fd.get('title')||'').trim(),
    dueAt, notifyAt, recurrence:String(fd.get('recurrence')||'none'), cost:Number(fd.get('cost'))||0,
    notes:String(fd.get('notes')||'').trim(), done:fd.get('done')==='on', lastNotifiedAt: existing?.notifyAt===notifyAt ? (existing?.lastNotifiedAt||'') : '',
    createdAt:existing?.createdAt||nowIso(), updatedAt:nowIso()
  };
  if (existing) Object.assign(existing,data); else state.reminders.push(data);
}

async function saveFuel(fd,id,files) {
  const existing = state.fuelEntries.find(x=>x.id===id);
  const liters = Number(fd.get('liters'))||0;
  const cost = Number(fd.get('cost'))||0;
  const attachmentIds = [...(existing?.attachmentIds||[]), ...(await filesToAttachmentIds(files,{kind:'fuel',recordId:id||''}))];
  const data = {
    id:id||uid(), vehicleId:String(fd.get('vehicleId')), date:String(fd.get('date')), km:Number(fd.get('km'))||0,
    liters, cost, pricePerLiter:Number(fd.get('pricePerLiter'))||(liters?cost/liters:0), station:String(fd.get('station')||'').trim(),
    fullTank:fd.get('fullTank')==='on', notes:String(fd.get('notes')||'').trim(), attachmentIds,
    createdAt:existing?.createdAt||nowIso(), updatedAt:nowIso()
  };
  if (existing) Object.assign(existing,data); else state.fuelEntries.unshift(data);
  updateVehicleKm(data.vehicleId,data.km);
}

async function saveTires(fd,id,files) {
  const existing = state.tireEntries.find(x=>x.id===id);
  const attachmentIds = [...(existing?.attachmentIds||[]), ...(await filesToAttachmentIds(files,{kind:'tires',recordId:id||''}))];
  const data = {
    id:id||uid(), vehicleId:String(fd.get('vehicleId')), date:String(fd.get('date')), km:Number(fd.get('km'))||0,
    season:String(fd.get('season')), operation:String(fd.get('operation')), brand:String(fd.get('brand')||'').trim(), size:String(fd.get('size')||'').trim(),
    cost:Number(fd.get('cost'))||0, storage:String(fd.get('storage')||'').trim(), notes:String(fd.get('notes')||'').trim(), attachmentIds,
    createdAt:existing?.createdAt||nowIso(), updatedAt:nowIso()
  };
  if (existing) Object.assign(existing,data); else state.tireEntries.unshift(data);
  updateVehicleKm(data.vehicleId,data.km);
}

async function saveDocument(fd,id,files) {
  const existing = state.documents.find(x=>x.id===id);
  const attachmentIds = [...(existing?.attachmentIds||[]), ...(await filesToAttachmentIds(files,{kind:'document',recordId:id||''}))];
  if (!attachmentIds.length) throw new Error('Seleziona almeno un file.');
  const data = {
    id:id||uid(), vehicleId:String(fd.get('vehicleId')), title:String(fd.get('title')||'').trim(), category:String(fd.get('category')||'Altro'),
    date:String(fd.get('date')||dateOnly(nowIso())), notes:String(fd.get('notes')||'').trim(), attachmentIds,
    createdAt:existing?.createdAt||nowIso(), updatedAt:nowIso()
  };
  if (existing) Object.assign(existing,data); else state.documents.unshift(data);
}

function updateVehicleKm(vehicleId, km) {
  const v = vehicleById(vehicleId);
  if (v && Number(km)>Number(v.km)) { v.km=Number(km); v.updatedAt=nowIso(); }
}

async function deleteVehicle(id) {
  const v = vehicleById(id);
  if (!v || !confirm(`Eliminare ${v.brand} ${v.model} e tutto il suo storico?`)) return;
  const records = [
    ...state.maintenance.filter(x=>x.vehicleId===id), ...state.fuelEntries.filter(x=>x.vehicleId===id),
    ...state.tireEntries.filter(x=>x.vehicleId===id), ...state.documents.filter(x=>x.vehicleId===id)
  ];
  for (const record of records) for (const aid of (record.attachmentIds||[])) await removeAttachment(aid);
  if (v.photoId) await removeAttachment(v.photoId);
  state.vehicles = state.vehicles.filter(x=>x.id!==id);
  state.maintenance = state.maintenance.filter(x=>x.vehicleId!==id);
  state.fuelEntries = state.fuelEntries.filter(x=>x.vehicleId!==id);
  state.tireEntries = state.tireEntries.filter(x=>x.vehicleId!==id);
  state.documents = state.documents.filter(x=>x.vehicleId!==id);
  state.reminders = state.reminders.filter(x=>x.vehicleId!==id);
  await persistState();
  toast('Veicolo eliminato');
}

async function deleteDocument(id) {
  const doc = state.documents.find(x=>x.id===id);
  if (!doc || !confirm(`Eliminare “${doc.title}”?`)) return;
  for (const aid of doc.attachmentIds||[]) await removeAttachment(aid);
  state.documents = state.documents.filter(x=>x.id!==id);
  await persistState();
  toast('Documento eliminato');
}

async function openVehicleDetail(id) {
  const v = vehicleById(id);
  if (!v) return;
  currentDetail = { type:'vehicle', id };
  $('#detail-title').textContent = `${v.brand} ${v.model}`;
  const action = $('#detail-action-btn');
  action.textContent = 'Stampa PDF';
  action.dataset.action = 'print';
  const maintenance = state.maintenance.filter(x=>x.vehicleId===id).sort(sortByDateDesc);
  const fuel = state.fuelEntries.filter(x=>x.vehicleId===id).sort(sortByDateDesc);
  const tires = state.tireEntries.filter(x=>x.vehicleId===id).sort(sortByDateDesc);
  const reminders = state.reminders.filter(x=>x.vehicleId===id).sort((a,b)=>parseDate(a.dueAt)-parseDate(b.dueAt));
  const expenses = [...maintenance,...fuel,...tires].reduce((s,x)=>s+(Number(x.cost)||0),0);
  $('#detail-content').innerHTML = `<div class="passport-header">
      <span class="hero-kicker">PASSAPORTO MANUTENZIONE</span>
      <h1>${esc(v.brand)} ${esc(v.model)}</h1>
      <p>${esc(v.year||'')} · ${esc(v.fuel||'')} · ${number(v.km)} km${v.plate?` · ${esc(v.plate)}`:''}</p>
    </div>
    <div class="mini-stat-grid" style="margin-top:14px"><div class="mini-stat"><span>Spesa registrata</span><strong>${currency(expenses)}</strong></div><div class="mini-stat"><span>Interventi</span><strong>${maintenance.length}</strong></div></div>
    <section class="passport-section"><h2>Manutenzioni</h2>${maintenance.length?`<table class="passport-table"><thead><tr><th>Data</th><th>Intervento</th><th>Km</th><th>Costo</th><th>Officina / note</th></tr></thead><tbody>${maintenance.map(x=>`<tr><td>${localDate(x.date)}</td><td>${esc(x.type)}</td><td>${number(x.km)}</td><td>${currency(x.cost)}</td><td>${esc(x.workshop||x.notes||'—')}</td></tr>`).join('')}</tbody></table>`:emptyCard('Nessuna manutenzione','')}</section>
    <section class="passport-section"><h2>Rifornimenti</h2>${fuel.length?`<table class="passport-table"><thead><tr><th>Data</th><th>Km</th><th>Litri</th><th>Costo</th><th>Distributore</th></tr></thead><tbody>${fuel.map(x=>`<tr><td>${localDate(x.date)}</td><td>${number(x.km)}</td><td>${number(x.liters,2)}</td><td>${currency(x.cost)}</td><td>${esc(x.station||'—')}</td></tr>`).join('')}</tbody></table>`:emptyCard('Nessun rifornimento','')}</section>
    <section class="passport-section"><h2>Gomme</h2>${tires.length?`<table class="passport-table"><thead><tr><th>Data</th><th>Operazione</th><th>Tipo</th><th>Km</th><th>Costo</th></tr></thead><tbody>${tires.map(x=>`<tr><td>${localDate(x.date)}</td><td>${esc(x.operation||'—')}</td><td>${esc(x.season||'—')} ${esc(x.brand||'')}</td><td>${number(x.km)}</td><td>${currency(x.cost)}</td></tr>`).join('')}</tbody></table>`:emptyCard('Nessun cambio gomme','')}</section>
    <section class="passport-section"><h2>Scadenze</h2>${reminders.length?`<table class="passport-table"><thead><tr><th>Scadenza</th><th>Tipo</th><th>Stato</th><th>Note</th></tr></thead><tbody>${reminders.map(x=>`<tr><td>${localDate(x.dueAt,true)}</td><td>${esc(x.title||x.type)}</td><td>${esc(reminderStatus(x).label)}</td><td>${esc(x.notes||'—')}</td></tr>`).join('')}</tbody></table>`:emptyCard('Nessuna scadenza','')}</section>`;
  $('#detail-modal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

async function openDocumentDetail(id) {
  const doc = state.documents.find(x=>x.id===id);
  if (!doc) return;
  currentDetail = {type:'document',id};
  $('#detail-title').textContent = doc.title;
  const action = $('#detail-action-btn');
  action.textContent = 'Modifica';
  action.dataset.action = 'edit-document';
  const attachments = [];
  for (const aid of doc.attachmentIds||[]) {
    const att = await getAttachment(aid);
    if (att) attachments.push(att);
  }
  $('#detail-content').innerHTML = `<article class="document-card"><h2 style="margin-top:0">${esc(doc.title)}</h2><p>${esc(vehicleLabel(doc.vehicleId))} · ${localDate(doc.date)} · ${esc(doc.category)}</p><p>${esc(doc.notes||'')}</p></article><div id="detail-attachments" class="stack" style="margin-top:12px"></div>`;
  const container = $('#detail-attachments');
  for (const att of attachments) {
    const url = URL.createObjectURL(att.blob);
    const image = att.type.startsWith('image/');
    container.insertAdjacentHTML('beforeend', `<article class="document-card">${image?`<img class="detail-photo" src="${url}" alt="${esc(att.name)}">`:`<div class="empty-card"><strong>📄 ${esc(att.name)}</strong><p>${esc(att.type)}</p></div>`}<div class="card-actions two" style="margin-top:10px"><a class="card-action primary" href="${url}" download="${esc(att.name)}" style="text-decoration:none;text-align:center">Salva file</a><button class="card-action danger" type="button" data-remove-doc-attachment="${esc(att.id)}" data-doc-id="${esc(doc.id)}">Rimuovi</button></div></article>`);
  }
  $('#detail-modal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

async function openRecordAttachments(type, id) {
  const map={maintenance:'maintenance',fuel:'fuelEntries',tires:'tireEntries'};
  const record=state[map[type]]?.find(x=>x.id===id);
  if(!record)return;
  const title=type==='maintenance'?(record.type||'Manutenzione'):type==='fuel'?'Rifornimento':`Gomme ${record.season||''}`.trim();
  currentDetail={type:'record-attachments',recordType:type,id};
  $('#detail-title').textContent=title;
  const action=$('#detail-action-btn'); action.textContent='Modifica'; action.dataset.action='edit-record';
  $('#detail-content').innerHTML=`<article class="document-card"><h2 style="margin-top:0">${esc(title)}</h2><p>${esc(vehicleLabel(record.vehicleId))} · ${localDate(record.date)} · ${record.attachmentIds?.length||0} allegati</p><p>${esc(record.notes||record.workshop||record.station||'')}</p></article><div id="detail-attachments" class="stack" style="margin-top:12px"></div>`;
  const container=$('#detail-attachments');
  for(const aid of record.attachmentIds||[]){
    const att=await getAttachment(aid); if(!att)continue;
    const url=URL.createObjectURL(att.blob); const image=att.type.startsWith('image/');
    container.insertAdjacentHTML('beforeend',`<article class="document-card">${image?`<img class="detail-photo" src="${url}" alt="${esc(att.name)}">`:`<div class="empty-card"><strong>📄 ${esc(att.name)}</strong><p>${esc(att.type)}</p></div>`}<div class="card-actions two" style="margin-top:10px"><a class="card-action primary" href="${url}" download="${esc(att.name)}" style="text-decoration:none;text-align:center">Salva file</a><button class="card-action danger" type="button" data-remove-record-attachment="${esc(att.id)}" data-record-type="${esc(type)}" data-record-id="${esc(id)}">Rimuovi</button></div></article>`);
  }
  $('#detail-modal').classList.remove('hidden'); document.body.style.overflow='hidden';
}

async function removeRecordAttachment(type, recordId, attachmentId) {
  const map={maintenance:'maintenance',fuel:'fuelEntries',tires:'tireEntries'};
  const record=state[map[type]]?.find(x=>x.id===recordId);
  if(!record || !confirm('Rimuovere questo allegato?'))return;
  record.attachmentIds=(record.attachmentIds||[]).filter(x=>x!==attachmentId);
  await removeAttachment(attachmentId); await persistState(); closeDetail(); toast('Allegato rimosso');
}

function closeDetail() {
  currentDetail = null;
  $('#detail-modal').classList.add('hidden');
  document.body.style.overflow = '';
}

async function removeDocumentAttachment(docId, attachmentId) {
  const doc = state.documents.find(x=>x.id===docId);
  if (!doc || !confirm('Rimuovere questo file?')) return;
  doc.attachmentIds = (doc.attachmentIds||[]).filter(id=>id!==attachmentId);
  await removeAttachment(attachmentId);
  if (!doc.attachmentIds.length) state.documents = state.documents.filter(x=>x.id!==docId);
  await persistState();
  closeDetail();
  toast('File rimosso');
}

async function completeReminder(id) {
  const r = state.reminders.find(x=>x.id===id);
  if (!r) return;
  if (r.recurrence && r.recurrence !== 'none') {
    const oldDue = r.dueAt, oldNotify = r.notifyAt;
    r.dueAt = addToDate(oldDue,r.recurrence);
    r.notifyAt = addToDate(oldNotify,r.recurrence);
    r.lastNotifiedAt = '';
    r.updatedAt = nowIso();
    toast(r.recurrence==='yearly'?'Scadenza spostata al prossimo anno':'Scadenza spostata al prossimo mese');
  } else {
    r.done = true; r.updatedAt=nowIso();
    toast('Scadenza completata');
  }
  await persistState();
}

async function reopenReminder(id) {
  const r = state.reminders.find(x=>x.id===id); if(!r)return;
  r.done=false; r.updatedAt=nowIso(); await persistState(); toast('Scadenza riaperta');
}

function downloadFile(content, filename, type='application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content],{type});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download=filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),3000);
}

async function shareOrDownload(content, filename, type='application/octet-stream', shareTitle='AutoLog') {
  const blob = content instanceof Blob ? content : new Blob([content],{type});
  try {
    const file = new File([blob], filename, { type: blob.type || type });
    if (navigator.share && navigator.canShare?.({files:[file]})) {
      await navigator.share({title:shareTitle,files:[file]});
      return 'shared';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
    console.warn('Condivisione non disponibile',err);
  }
  downloadFile(blob,filename,type);
  return 'downloaded';
}

async function addReminderToCalendar(id) {
  const r = state.reminders.find(x=>x.id===id); if(!r)return;
  const start = parseDate(r.dueAt);
  const end = new Date(start.getTime()+30*60000);
  const notify = parseDate(r.notifyAt || r.dueAt);
  const seconds = Math.max(0,Math.round((start-notify)/1000));
  const fmt = d => d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
  const clean = s => String(s||'').replace(/\\/g,'\\\\').replace(/\n/g,'\\n').replace(/,/g,'\\,').replace(/;/g,'\\;');
  const title = clean(r.title||r.type||'Scadenza AutoLog');
  const description = clean(`${vehicleLabel(r.vehicleId)}${r.notes?`\n${r.notes}`:''}`);
  const rrule = r.recurrence==='monthly' ? '\r\nRRULE:FREQ=MONTHLY' : r.recurrence==='yearly' ? '\r\nRRULE:FREQ=YEARLY' : '';
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//AutoLog//IT\r\nCALSCALE:GREGORIAN\r\nBEGIN:VEVENT\r\nUID:${r.id}@autolog\r\nDTSTAMP:${fmt(new Date())}\r\nDTSTART:${fmt(start)}\r\nDTEND:${fmt(end)}\r\nSUMMARY:${title}\r\nDESCRIPTION:${description}${rrule}\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:${title}\r\nTRIGGER:-PT${seconds}S\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  const result = await shareOrDownload(ics,`AutoLog_${(r.title||r.type||'scadenza').replace(/[^a-z0-9]/gi,'_')}.ics`,'text/calendar;charset=utf-8','Scadenza AutoLog');
  if (result !== 'cancelled') toast('Apri il file e aggiungilo al Calendario iPhone',4200);
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    if (reg.waiting) showUpdateAvailable(reg.waiting);
    reg.addEventListener('updatefound',()=>{
      const worker=reg.installing; if(!worker)return;
      worker.addEventListener('statechange',()=>{ if(worker.state==='installed' && navigator.serviceWorker.controller) showUpdateAvailable(worker); });
    });
    navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload());
  } catch (err) { console.warn('Service worker non registrato',err); }
}
function showUpdateAvailable(worker) {
  waitingServiceWorker=worker;
  $('#update-banner')?.classList.remove('hidden');
}

async function enableNotifications() {
  if (!supportsNotifications()) return toast('Notifiche non supportate');
  if (!isStandalone()) return toast('Aggiungi prima AutoLog alla schermata Home');
  try {
    const permission = await Notification.requestPermission();
    state.settings.notificationsEnabled = permission === 'granted';
    await persistState();
    if (permission === 'granted') {
      await showNotification('AutoLog è pronta', 'Riceverai gli avvisi configurati quando l’app può eseguirli.', 'autolog-test');
    } else toast('Permesso notifiche non concesso');
  } catch (err) { toast('Non è stato possibile attivare le notifiche'); }
}

async function showNotification(title, body, tag='autolog') {
  if (!supportsNotifications() || Notification.permission !== 'granted') return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification(title, { body, icon:'./icon-192.png', badge:'./icon-192.png', tag, renotify:false, data:{url:'./'} });
    return true;
  } catch (err) { console.warn(err); return false; }
}

async function checkDueNotifications() {
  if (!supportsNotifications() || Notification.permission !== 'granted') return;
  const now = Date.now();
  let changed = false;
  for (const r of state.reminders) {
    if (r.done || !r.notifyAt || r.lastNotifiedAt === r.notifyAt) continue;
    if (parseDate(r.notifyAt).getTime() <= now) {
      const ok = await showNotification(r.title||r.type||'Scadenza AutoLog', `${vehicleLabel(r.vehicleId)} · scadenza ${localDate(r.dueAt,true)}`, `reminder-${r.id}-${r.notifyAt}`);
      if (ok) { r.lastNotifiedAt = r.notifyAt; changed = true; }
    }
  }
  if (changed) { state.settings.lastNotificationCheck=nowIso(); await persistState(); }
}

function blobToDataUrl(blob) {
  return new Promise((resolve,reject)=>{ const reader=new FileReader(); reader.onload=()=>resolve(reader.result); reader.onerror=()=>reject(reader.error); reader.readAsDataURL(blob); });
}
function dataUrlToBlob(dataUrl) {
  const [header,data] = dataUrl.split(',');
  const mime = (header.match(/data:([^;]+)/)||[])[1] || 'application/octet-stream';
  const bytes = Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  return new Blob([bytes],{type:mime});
}

async function buildBackupObject() {
  const attachments = await idbGetAll(ATTACHMENT_STORE);
  const serialized = [];
  for (const att of attachments) {
    serialized.push({ id:att.id, name:att.name, type:att.type, size:att.size, createdAt:att.createdAt, kind:att.kind||'', vehicleId:att.vehicleId||'', recordId:att.recordId||'', dataUrl:await blobToDataUrl(att.blob) });
  }
  return { format:'autolog-backup', version:APP_VERSION, exportedAt:nowIso(), state, attachments:serialized };
}

async function exportBackup() {
  toast('Preparazione backup…',1500);
  const backup = await buildBackupObject();
  const result = await shareOrDownload(JSON.stringify(backup,null,2),`AutoLog_backup_${dateOnly(nowIso())}.json`,'application/json','Backup AutoLog');
  if (result !== 'cancelled') toast('Backup esportato');
}

async function importBackupFile(file, ask=true) {
  const text = await file.text();
  let backup = JSON.parse(text);
  if (backup.format !== 'autolog-backup' || !backup.state) {
    if (Array.isArray(backup.vehicles) && Array.isArray(backup.logs)) {
      localStorage.setItem('autolog_db', JSON.stringify(backup));
      backup = {format:'autolog-backup',state:migrateLegacyState(),attachments:[]};
    } else throw new Error('Questo file non è un backup AutoLog valido.');
  }
  if (ask && !confirm('Importare il backup sostituendo i dati attuali?')) return;
  await idbClear(ATTACHMENT_STORE);
  for (const att of backup.attachments||[]) {
    if (att.dataUrl) await idbPut(ATTACHMENT_STORE,{ ...att, blob:dataUrlToBlob(att.dataUrl) });
  }
  state = normalizeState(backup.state);
  await persistState();
  toast('Backup importato');
}

async function resetApp() {
  if (!confirm('Cancellare definitivamente tutti i dati di AutoLog?')) return;
  await idbClear(ATTACHMENT_STORE);
  state = initialState();
  state.vehicles = [];
  await persistState();
  toast('AutoLog ripristinata');
}

function cloudConfigured() {
  const c=state.settings.cloud; return /^https:\/\//.test(c.url) && !!c.anonKey;
}
function cloudSession() {
  try { return JSON.parse(localStorage.getItem('autolog_cloud_session') || 'null'); } catch { return null; }
}
function cloudToken() { return cloudSession()?.accessToken || ''; }
function storeCloudSession(json) {
  const session = {
    accessToken: json.access_token, refreshToken: json.refresh_token || '', userId: json.user?.id || cloudSession()?.userId || '',
    expiresAt: Date.now() + (Number(json.expires_in || 3600) * 1000)
  };
  localStorage.setItem('autolog_cloud_session', JSON.stringify(session));
}
async function ensureCloudToken() {
  const session = cloudSession();
  if (!session?.accessToken) throw new Error('Accedi prima al cloud.');
  if (session.expiresAt > Date.now() + 60000 || !session.refreshToken) return session.accessToken;
  const res = await fetch(state.settings.cloud.url + '/auth/v1/token?grant_type=refresh_token', {
    method:'POST', headers:{'Content-Type':'application/json','apikey':state.settings.cloud.anonKey},
    body:JSON.stringify({refresh_token:session.refreshToken})
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) { localStorage.removeItem('autolog_cloud_session'); throw new Error('Sessione cloud scaduta. Accedi di nuovo.'); }
  storeCloudSession(json);
  return json.access_token;
}
function renderCloudPanel() {
  const c = state.settings.cloud;
  const logged = !!cloudToken();
  $('#cloud-panel').innerHTML = `
    <div class="sync-status"><strong>${logged?'✅ Account collegato':cloudConfigured()?'Configurazione salvata':'Configurazione richiesta'}</strong><span>${c.lastSync?`Ultima sincronizzazione: ${localDate(c.lastSync,true)} (${c.lastSyncDirection==='upload'?'caricamento':'download'})`:'Nessuna sincronizzazione eseguita'}</span></div>
    <p class="helper" style="margin:0 0 12px">La sincronizzazione automatica richiede un progetto Supabase gratuito. Nel pacchetto trovi il file <b>SUPABASE_SETUP.sql</b> da eseguire una sola volta.</p>
    <div class="field"><label>URL progetto Supabase</label><input id="cloud-url" value="${esc(c.url)}" placeholder="https://xxxxx.supabase.co"></div>
    <div class="field"><label>Chiave anon pubblica</label><input id="cloud-key" value="${esc(c.anonKey)}" placeholder="eyJ..."></div>
    <div class="field"><label>Email</label><input id="cloud-email" type="email" value="${esc(c.email)}" autocomplete="username"></div>
    <div class="field"><label>Password account cloud</label><input id="cloud-password" type="password" autocomplete="current-password"></div>
    <div class="button-stack">
      <button id="save-cloud-config-btn" class="wide-button secondary" type="button">Salva configurazione</button>
      ${logged?`<button id="cloud-upload-btn" class="wide-button primary" type="button">Carica dati nel cloud</button><button id="cloud-download-btn" class="wide-button secondary" type="button">Scarica dati dal cloud</button><button id="cloud-logout-btn" class="wide-button danger" type="button">Disconnetti account</button>`:`<button id="cloud-login-btn" class="wide-button primary" type="button">Accedi</button><button id="cloud-signup-btn" class="wide-button secondary" type="button">Crea account</button>`}
    </div>
    <div class="checkbox-field" style="margin-top:12px"><input id="cloud-autosync" type="checkbox" ${c.autoSync?'checked':''} ${logged?'':'disabled'}><label for="cloud-autosync">Sincronizza automaticamente dopo ogni modifica</label></div>`;
}

async function saveCloudConfig() {
  state.settings.cloud.url = ($('#cloud-url').value||'').trim().replace(/\/$/,'');
  state.settings.cloud.anonKey = ($('#cloud-key').value||'').trim();
  state.settings.cloud.email = ($('#cloud-email').value||'').trim();
  await persistState(); toast('Configurazione cloud salvata');
}

async function supabaseAuth(mode) {
  const password=$('#cloud-password')?.value || '';
  state.settings.cloud.url = ($('#cloud-url')?.value||'').trim().replace(/\/$/,'');
  state.settings.cloud.anonKey = ($('#cloud-key')?.value||'').trim();
  state.settings.cloud.email = ($('#cloud-email')?.value||'').trim();
  await idbPut(STATE_STORE, state, STATE_KEY);
  if (!cloudConfigured()) throw new Error('Inserisci URL e chiave anon Supabase.');
  const email=state.settings.cloud.email;
  if (!email || !password) throw new Error('Inserisci email e password.');
  const path = mode==='signup' ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password';
  const res = await fetch(state.settings.cloud.url+path,{method:'POST',headers:{'Content-Type':'application/json','apikey':state.settings.cloud.anonKey},body:JSON.stringify({email,password})});
  const json = await res.json();
  if (!res.ok) throw new Error(json.msg||json.error_description||json.message||'Accesso non riuscito');
  if (json.access_token) {
    storeCloudSession(json);
    toast(mode==='signup'?'Account creato e collegato':'Accesso effettuato');
  } else {
    toast('Account creato. Controlla l’email per confermarlo.',4500);
  }
  renderMore();
}

async function cloudRequest(method, body) {
  const token=await ensureCloudToken();
  const url=state.settings.cloud.url+'/rest/v1/autolog_backups?on_conflict=user_id';
  const headers={'apikey':state.settings.cloud.anonKey,'Authorization':`Bearer ${token}`,'Content-Type':'application/json','Prefer':method==='POST'?'resolution=merge-duplicates,return=minimal':'return=representation'};
  const target = method==='GET' ? state.settings.cloud.url+'/rest/v1/autolog_backups?select=payload,updated_at&limit=1' : url;
  const res=await fetch(target,{method,headers,body:body?JSON.stringify(body):undefined});
  if (!res.ok) { const t=await res.text(); throw new Error(t||'Operazione cloud non riuscita'); }
  return method==='GET'?res.json():null;
}

async function cloudUpload(silent=false) {
  const userId=cloudSession()?.userId;
  if (!userId) throw new Error('Sessione cloud non valida. Accedi di nuovo.');
  if (!silent) toast('Caricamento cloud…',1500);
  const payload=await buildBackupObject();
  await cloudRequest('POST',[{user_id:userId,payload,updated_at:nowIso()}]);
  state.settings.cloud.lastSync=nowIso(); state.settings.cloud.lastSyncDirection='upload';
  await idbPut(STATE_STORE,state,STATE_KEY);
  if (!silent) { renderMore(); toast('Dati caricati nel cloud'); }
}

async function cloudDownload() {
  if (!confirm('Scaricare il backup cloud sostituendo i dati presenti su questo dispositivo?')) return;
  toast('Download cloud…',1500);
  const rows=await cloudRequest('GET');
  if (!rows?.length || !rows[0].payload) throw new Error('Nessun backup cloud trovato.');
  const backup=rows[0].payload;
  await idbClear(ATTACHMENT_STORE);
  for (const att of backup.attachments||[]) await idbPut(ATTACHMENT_STORE,{...att,blob:dataUrlToBlob(att.dataUrl)});
  state=normalizeState(backup.state);
  state.settings.cloud.lastSync=nowIso(); state.settings.cloud.lastSyncDirection='download';
  await persistState(); toast('Dati scaricati dal cloud');
}

function scheduleCloudUpload() {
  clearTimeout(cloudSyncTimer);
  cloudSyncTimer=setTimeout(()=>cloudUpload(true).catch(err=>console.warn('Auto-sync:',err)),2500);
}

async function passwordHash(password, saltBytes) {
  const material = await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2',salt:saltBytes,iterations:150000,hash:'SHA-256'},material,256);
  return bytesToBase64Url(bits);
}

function renderSecurityPanel() {
  const s=state.settings.security;
  $('#security-panel').innerHTML = `
    <div class="sync-status"><strong>${s.enabled?'🔒 Blocco attivo':'Blocco disattivato'}</strong><span>${s.biometricEnabled?'Face ID / Touch ID configurato':'Puoi impostare una password e aggiungere lo sblocco biometrico'}</span></div>
    <div class="field"><label>${s.passwordHash?'Nuova password':'Imposta password'}</label><input id="security-password" type="password" inputmode="numeric" autocomplete="new-password" placeholder="Almeno 4 caratteri"></div>
    <div class="field"><label>Ripeti password</label><input id="security-password-confirm" type="password" inputmode="numeric" autocomplete="new-password"></div>
    <div class="button-stack">
      <button id="set-password-btn" class="wide-button primary" type="button">${s.passwordHash?'Cambia password':'Attiva password'}</button>
      ${s.passwordHash?`<button id="remove-password-btn" class="wide-button danger" type="button">Disattiva password</button>`:''}
      ${s.biometricEnabled?`<button id="remove-biometric-btn" class="wide-button danger" type="button">Rimuovi Face ID / Touch ID</button>`:`<button id="enable-biometric-btn" class="wide-button secondary" type="button" ${canUseBiometric()&&s.passwordHash?'':'disabled'}>Attiva Face ID / Touch ID</button>`}
      ${s.enabled?`<button id="lock-now-btn" class="wide-button secondary" type="button">Blocca adesso</button>`:''}
    </div>
    <div class="field" style="margin-top:13px"><label>Blocco automatico</label><select id="auto-lock-select"><option value="0" ${Number(s.autoLockMinutes)===0?'selected':''}>Subito quando esco</option><option value="1" ${Number(s.autoLockMinutes)===1?'selected':''}>Dopo 1 minuto</option><option value="5" ${Number(s.autoLockMinutes)===5?'selected':''}>Dopo 5 minuti</option><option value="15" ${Number(s.autoLockMinutes)===15?'selected':''}>Dopo 15 minuti</option></select></div>
    <p class="helper">Il blocco protegge l’accesso nell’uso normale. I dati locali non sono cifrati come in un’app bancaria.</p>`;
}

async function setPassword() {
  const p=$('#security-password').value, c=$('#security-password-confirm').value;
  if (p.length<4) throw new Error('Usa almeno 4 caratteri.');
  if (p!==c) throw new Error('Le password non coincidono.');
  const salt=randomBytes(16);
  state.settings.security.passwordSalt=bytesToBase64Url(salt);
  state.settings.security.passwordHash=await passwordHash(p,salt);
  state.settings.security.enabled=true;
  await persistState(); toast('Password attivata');
}

async function removePassword() {
  if (!confirm('Disattivare password e Face ID?')) return;
  state.settings.security={...state.settings.security,enabled:false,passwordHash:'',passwordSalt:'',biometricEnabled:false,biometricCredentialId:'',biometricUserId:''};
  appUnlocked=true;
  await persistState(); toast('Blocco disattivato');
}

async function enableBiometric() {
  if (!canUseBiometric()) throw new Error('Face ID / Touch ID non è disponibile in questo contesto. Pubblica AutoLog in HTTPS e aprila dall’icona Home.');
  const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  if (!available) throw new Error('Nessun sistema biometrico disponibile sul dispositivo.');
  const userId=randomBytes(16);
  const credential=await navigator.credentials.create({publicKey:{
    challenge:randomBytes(32), rp:{name:'AutoLog'}, user:{id:userId,name:'autolog-local',displayName:'AutoLog'},
    pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}], timeout:60000,
    authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'preferred',userVerification:'required'}, attestation:'none'
  }});
  state.settings.security.biometricCredentialId=bytesToBase64Url(credential.rawId);
  state.settings.security.biometricUserId=bytesToBase64Url(userId);
  state.settings.security.biometricEnabled=true;
  state.settings.security.enabled=true;
  await persistState(); toast('Face ID / Touch ID attivato');
}

async function unlockWithBiometric() {
  const s=state.settings.security;
  if (!s.biometricCredentialId) throw new Error('Sblocco biometrico non configurato.');
  await navigator.credentials.get({publicKey:{
    challenge:randomBytes(32), allowCredentials:[{type:'public-key',id:base64UrlToBytes(s.biometricCredentialId)}],
    userVerification:'required', timeout:60000
  }});
  unlockApp();
}

async function unlockWithPassword(password) {
  const s=state.settings.security;
  const hash=await passwordHash(password,base64UrlToBytes(s.passwordSalt));
  if (hash!==s.passwordHash) throw new Error('Password errata.');
  unlockApp();
}

function unlockApp() {
  appUnlocked=true;
  $('#lock-screen').classList.add('hidden');
  $('#lock-message').textContent='';
  document.body.style.overflow='';
}

function lockApp() {
  if (!state.settings.security.enabled) return;
  appUnlocked=false;
  $('#lock-screen').classList.remove('hidden');
  document.body.style.overflow='hidden';
  const s=state.settings.security;
  $('#lock-actions').innerHTML = `${s.biometricEnabled?`<button id="unlock-biometric-btn" class="wide-button primary" type="button">Sblocca con Face ID / Touch ID</button>`:''}<input id="unlock-password" type="password" inputmode="numeric" autocomplete="current-password" placeholder="Password"><button id="unlock-password-btn" class="wide-button secondary" type="button">Sblocca con password</button>`;
  setTimeout(()=>s.biometricEnabled && unlockWithBiometric().catch(()=>{}),250);
}

function renderPreferencesPanel() {
  $('#preferences-panel').innerHTML = `
    <div class="field"><label>Preavviso predefinito</label><select id="default-reminder-days"><option value="1" ${state.settings.defaultReminderDays==1?'selected':''}>1 giorno prima</option><option value="3" ${state.settings.defaultReminderDays==3?'selected':''}>3 giorni prima</option><option value="7" ${state.settings.defaultReminderDays==7?'selected':''}>7 giorni prima</option><option value="15" ${state.settings.defaultReminderDays==15?'selected':''}>15 giorni prima</option><option value="30" ${state.settings.defaultReminderDays==30?'selected':''}>30 giorni prima</option></select></div>
    <div class="field"><label>Aspetto</label><select id="theme-select"><option value="system" ${state.settings.theme==='system'?'selected':''}>Come iPhone</option><option value="light" ${state.settings.theme==='light'?'selected':''}>Chiaro</option><option value="dark" ${state.settings.theme==='dark'?'selected':''}>Scuro</option></select></div>
    <div class="sync-status"><strong>${isStandalone()?'✅ Installata come web app':'Apri da Safari e aggiungi alla Home'}</strong><span>${navigator.onLine?'Connessione disponibile':'Modalità offline'} · Versione ${APP_VERSION}</span></div>
    <div id="storage-usage" class="storage-meter helper">Calcolo spazio utilizzato…</div>
    <button id="check-update-btn" class="wide-button secondary" type="button">Controlla aggiornamenti</button>`;
  renderStorageUsage();
}
async function renderStorageUsage() {
  const el=$('#storage-usage'); if(!el || !navigator.storage?.estimate)return;
  try { const {usage=0,quota=0}=await navigator.storage.estimate(); const pct=quota?Math.min(100,usage/quota*100):0; const mb=n=>`${(n/1048576).toFixed(n>104857600?0:1)} MB`; el.innerHTML=`<strong>Spazio AutoLog</strong><div class="storage-track"><div class="storage-fill" style="width:${pct}%"></div></div><span>${mb(usage)} utilizzati${quota?` su ${mb(quota)} disponibili`:''}</span>`; } catch {}
}

async function deleteRecord(type,id) {
  const map={maintenance:'maintenance',fuel:'fuelEntries',tires:'tireEntries',reminder:'reminders',document:'documents'};
  const key=map[type]; if(!key)return;
  const record=state[key].find(x=>x.id===id); if(!record)return;
  if(!confirm('Eliminare definitivamente questo elemento?'))return;
  for(const aid of record.attachmentIds||[]) await removeAttachment(aid);
  state[key]=state[key].filter(x=>x.id!==id);
  closeForm(); await persistState(); toast('Elemento eliminato');
}

function switchView(name) {
  currentView=name;
  $$('.view').forEach(v=>v.classList.toggle('active',v.id===`view-${name}`));
  $$('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.nav===name));
  const titles={home:'Il tuo garage',garage:'Garage',add:'Aggiungi',reminders:'Avvisi',more:'Altro'};
  $('#page-title').textContent=titles[name]||'AutoLog';
  window.scrollTo({top:0,behavior:'smooth'});
  if(name==='reminders') checkDueNotifications();
}

function handleAsync(promise) {
  Promise.resolve(promise).catch(err=>{ console.error(err); toast(err.message||'Operazione non riuscita',4000); });
}

function bindEvents() {
  document.addEventListener('click', event => {
    const target=event.target.closest('button,a,label');
    if(!target)return;

    if(target.dataset.nav){ switchView(target.dataset.nav); return; }
    if(target.dataset.openForm){ openForm(target.dataset.openForm,target.dataset.editId||''); return; }
    if(target.hasAttribute('data-close-form')){ closeForm(); return; }
    if(target.id==='close-modal-btn'){ closeForm(); return; }
    if(target.id==='close-detail-btn'){ closeDetail(); return; }
    if(target.id==='header-alert-btn'){ switchView('reminders'); return; }
    if(target.dataset.vehicleDetail){ handleAsync(openVehicleDetail(target.dataset.vehicleDetail)); return; }
    if(target.dataset.deleteVehicle){ handleAsync(deleteVehicle(target.dataset.deleteVehicle)); return; }
    if(target.dataset.completeReminder){ handleAsync(completeReminder(target.dataset.completeReminder)); return; }
    if(target.dataset.reopenReminder){ handleAsync(reopenReminder(target.dataset.reopenReminder)); return; }
    if(target.dataset.calendarReminder){ handleAsync(addReminderToCalendar(target.dataset.calendarReminder)); return; }
    if(target.dataset.viewDocument){ handleAsync(openDocumentDetail(target.dataset.viewDocument)); return; }
    if(target.dataset.viewRecordAttachments){ handleAsync(openRecordAttachments(target.dataset.viewRecordAttachments,target.dataset.recordId)); return; }
    if(target.dataset.deleteDocument){ handleAsync(deleteDocument(target.dataset.deleteDocument)); return; }
    if(target.dataset.removeDocAttachment){ handleAsync(removeDocumentAttachment(target.dataset.docId,target.dataset.removeDocAttachment)); return; }
    if(target.dataset.removeRecordAttachment){ handleAsync(removeRecordAttachment(target.dataset.recordType,target.dataset.recordId,target.dataset.removeRecordAttachment)); return; }
    if(target.dataset.deleteRecord){ handleAsync(deleteRecord(target.dataset.deleteRecord,target.dataset.recordId)); return; }

    if(target.id==='apply-update-btn'){ waitingServiceWorker?.postMessage({type:'SKIP_WAITING'}); return; }
    if(target.id==='enable-notifications-btn'){ handleAsync(enableNotifications()); return; }
    if(target.id==='test-notification-btn'){ handleAsync(showNotification('Notifica di prova','Gli avvisi AutoLog sono attivi.','test-'+Date.now())); return; }
    if(target.id==='export-backup-btn'){ handleAsync(exportBackup()); return; }
    if(target.id==='reset-app-btn'){ handleAsync(resetApp()); return; }

    if(target.id==='save-cloud-config-btn'){ handleAsync(saveCloudConfig()); return; }
    if(target.id==='cloud-login-btn'){ handleAsync(supabaseAuth('login')); return; }
    if(target.id==='cloud-signup-btn'){ handleAsync(supabaseAuth('signup')); return; }
    if(target.id==='cloud-upload-btn'){ handleAsync(cloudUpload()); return; }
    if(target.id==='cloud-download-btn'){ handleAsync(cloudDownload()); return; }
    if(target.id==='cloud-logout-btn'){ localStorage.removeItem('autolog_cloud_session');state.settings.cloud.autoSync=false;handleAsync(persistState());toast('Account disconnesso');return; }

    if(target.id==='set-password-btn'){ handleAsync(setPassword()); return; }
    if(target.id==='remove-password-btn'){ handleAsync(removePassword()); return; }
    if(target.id==='enable-biometric-btn'){ handleAsync(enableBiometric()); return; }
    if(target.id==='remove-biometric-btn'){ state.settings.security.biometricEnabled=false;state.settings.security.biometricCredentialId='';state.settings.security.biometricUserId='';handleAsync(persistState());toast('Face ID / Touch ID rimosso');return; }
    if(target.id==='lock-now-btn'){ lockApp(); return; }
    if(target.id==='unlock-biometric-btn'){ handleAsync(unlockWithBiometric()); return; }
    if(target.id==='unlock-password-btn'){ handleAsync(unlockWithPassword($('#unlock-password')?.value||'').catch(err=>{$('#lock-message').textContent=err.message;})); return; }

    if(target.id==='check-update-btn'){
      handleAsync((async()=>{const reg=await navigator.serviceWorker?.getRegistration();if(reg)await reg.update();toast('Controllo completato. Riapri AutoLog se compare un aggiornamento.');})()); return;
    }
    if(target.id==='detail-action-btn'){
      if(target.dataset.action==='print'){ window.print(); return; }
      if(target.dataset.action==='edit-document'&&currentDetail){ const id=currentDetail.id; closeDetail(); openForm('document',id); return; }
      if(target.dataset.action==='edit-record'&&currentDetail){ const {recordType,id}=currentDetail; closeDetail(); openForm(recordType,id); return; }
    }
  });

  document.addEventListener('change', event => {
    const t=event.target;
    if(t.id==='import-backup-input' && t.files?.[0]) { handleAsync(importBackupFile(t.files[0])); t.value=''; }
    if(t.id==='cloud-autosync'){ state.settings.cloud.autoSync=t.checked; handleAsync(persistState()); }
    if(t.id==='auto-lock-select'){ state.settings.security.autoLockMinutes=Number(t.value); handleAsync(persistState()); }
    if(t.id==='default-reminder-days'){ state.settings.defaultReminderDays=Number(t.value); handleAsync(persistState()); }
    if(t.id==='theme-select'){ state.settings.theme=t.value; applyTheme(t.value); handleAsync(persistState()); }
    if(t.id==='garage-sort'){ garageSort=t.value; renderGarage(); }
    if(t.id==='activity-filter'){ activityFilter=t.value; renderActivityArchive(); }
  });

  $('#dynamic-form').addEventListener('submit',handleFormSubmit);
  $('#modal-backdrop').addEventListener('click',closeForm);
  $('#reminder-filters').addEventListener('click', event=>{
    const btn=event.target.closest('[data-reminder-filter]'); if(!btn)return;
    reminderFilter=btn.dataset.reminderFilter;
    $$('#reminder-filters .filter-chip').forEach(x=>x.classList.toggle('active',x===btn));
    renderReminders();
  });

  document.addEventListener('input',event=>{
    const t=event.target;
    if(t.id==='garage-search'){ garageQuery=t.value.trim().toLowerCase(); renderGarage(); }
    if(t.id==='activity-search'){ activityQuery=t.value.trim().toLowerCase(); renderActivityArchive(); }
    if(t.id==='activity-filter'){ activityFilter=t.value; renderActivityArchive(); }
  });

  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'){ if(!$('#form-modal').classList.contains('hidden'))closeForm(); else if(!$('#detail-modal').classList.contains('hidden'))closeDetail(); }
    if(event.key==='Enter' && !$('#lock-screen').classList.contains('hidden') && document.activeElement?.id==='unlock-password') $('#unlock-password-btn')?.click();
  });

  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{if(state.settings.theme==='system')applyTheme('system');});
  window.addEventListener('online',()=>{$('#offline-banner').classList.add('hidden');renderPreferencesPanel();});
  window.addEventListener('offline',()=>{$('#offline-banner').classList.remove('hidden');renderPreferencesPanel();});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){ lastHiddenAt=Date.now(); }
    else {
      const minutes=Number(state.settings.security.autoLockMinutes)||0;
      if(state.settings.security.enabled && lastHiddenAt && Date.now()-lastHiddenAt>=minutes*60000) lockApp();
      handleAsync(checkDueNotifications());
    }
  });
}

async function init() {
  try {
    await registerServiceWorker();
    await loadState();
    applyTheme();
    bindEvents();
    renderAll();
    switchView('home');
    const requestedForm = new URLSearchParams(location.search).get('open');
    if (requestedForm && ['maintenance','reminder','fuel','tires','document','vehicle'].includes(requestedForm)) setTimeout(() => openForm(requestedForm), 250);
    $('#offline-banner').classList.toggle('hidden',navigator.onLine);
    if(navigator.storage?.persist) navigator.storage.persist().catch(()=>{});
    appUnlocked=!state.settings.security.enabled;
    if(!appUnlocked) lockApp();
    setTimeout(()=>handleAsync(checkDueNotifications()),1200);
    setInterval(()=>handleAsync(checkDueNotifications()),60000);
  } catch(err) {
    console.error(err);
    document.body.innerHTML=`<main style="padding:30px;font-family:-apple-system"><h1>AutoLog non può avviarsi</h1><p>${esc(err.message||err)}</p><p>Prova a ricaricare la pagina.</p></main>`;
  }
}

document.addEventListener('DOMContentLoaded',init);
