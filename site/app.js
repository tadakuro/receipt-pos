/* My Sales Notes — POS revamp (dark, mobile-first, offline-first).
 * Static site, localStorage first, optional Cloudflare Worker + D1 sync.
 * Data model (synced): entries + notes + note_state (legacy compat) + products.
 * UI: single direct-save form; day sales grouped per note with lock buttons.
 */
const SITE_KEY_HASH = "__SITE_KEY_HASH__";
const SITE_ENFORCED = typeof SITE_KEY_HASH === 'string' && !SITE_KEY_HASH.startsWith('__');
const SYNC_URL = "__SYNC_URL__";
const SYNC_ON = typeof SYNC_URL === 'string' && SYNC_URL.startsWith('http');

let settings = { shop_name: 'My Sales Notes', currency: 'Rp' };
let sessionKey = sessionStorage.getItem('sn_key') || null;
let viewDate = null;
let viewShift = 'pagi';
let authShift = 'pagi';
let payMethod = 'cash';
let editPid = null;

const $ = id => document.getElementById(id);
const localDay = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const todayStr = () => localDay(new Date());
const isIDR = () => ['rp', 'rp.', 'idr', 'rupiah'].includes(String(settings.currency || 'Rp').trim().toLowerCase());
const money = n => isIDR() ? 'Rp ' + Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 0 })
  : (settings.currency || 'Rp') + ' ' + Number(n || 0).toFixed(2);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const nowIso = () => new Date().toISOString();

/* ---------- storage ---------- */
const LS_E = 'sn_entries', LS_N = 'sn_notes', LS_S = 'sn_settings', LS_P = 'sn_pin';
const LS_D = 'sn_dirty', LS_DN = 'sn_dirty_notes', LS_DS = 'sn_dirty_states';
const LS_ST = 'sn_states', LS_LP = 'sn_last_pull', LS_MG = 'sn_migrated';
const LS_PD = 'sn_products', LS_DP = 'sn_dirty_products';
const LS_SU = 'sn_settings_updated', LS_DSET = 'sn_dirty_settings';
const LS_SH = 'sn_last_shift', SS_SH = 'sn_shift';
const loadEntries = () => { try { return JSON.parse(localStorage.getItem(LS_E)) || []; } catch (e) { return []; } };
const saveEntries = l => localStorage.setItem(LS_E, JSON.stringify(l));
const loadNotes = () => { try { return JSON.parse(localStorage.getItem(LS_N)) || []; } catch (e) { return []; } };
const saveNotes = l => localStorage.setItem(LS_N, JSON.stringify(l));
const loadProducts = () => { try { return JSON.parse(localStorage.getItem(LS_PD)) || []; } catch (e) { return []; } };
const saveProducts = l => localStorage.setItem(LS_PD, JSON.stringify(l));
const loadStates = () => { try { return JSON.parse(localStorage.getItem(LS_ST)) || {}; } catch (e) { return {}; } };

function markDirty(id) { try { const d = JSON.parse(localStorage.getItem(LS_D) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_D, JSON.stringify(d)); } } catch (e) {} }
function markDirtyNote(id) { try { const d = JSON.parse(localStorage.getItem(LS_DN) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_DN, JSON.stringify(d)); } } catch (e) {} }
function markDirtyState(id) { try { const d = JSON.parse(localStorage.getItem(LS_DS) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_DS, JSON.stringify(d)); } } catch (e) {} }
function markDirtyProduct(id) { try { const d = JSON.parse(localStorage.getItem(LS_DP) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_DP, JSON.stringify(d)); } } catch (e) {} }

function migrate() {
  const entries = loadEntries();
  let notes = loadNotes();
  let touchedE = false;
  entries.forEach(e => {
    if (!e.updated_at) { e.updated_at = e.created_at || nowIso(); touchedE = true; }
    if (e.deleted === undefined) { e.deleted = 0; touchedE = true; }
    if (!e.note_id) touchedE = true;
  });
  let touchedN = false;
  notes.forEach(n => {
    if (!n.updated_at) { n.updated_at = n.created_at || nowIso(); touchedN = true; }
    if (n.deleted === undefined) { n.deleted = 0; touchedN = true; }
    if (!n.shift) {
      // Backfill: infer shift from title, else default to pagi.
      // Old single-note days become Pagi so they keep syncing untouched.
      // Also maps the short-lived '1'/'2' values from the 2-shift build.
      const t = String(n.title || '').toLowerCase();
      if (t.includes('lembur') || t.includes('malam') || t.includes('shift 3') || t.includes('shift3')) n.shift = 'lembur';
      else if (t.includes('siang') || t.includes('shift 2') || t.includes('shift2') || t.includes('kasir 2')) n.shift = 'siang';
      else n.shift = 'pagi';
      touchedN = true;
    } else {
      const before = n.shift;
      n.shift = normShift(n.shift);
      if (n.shift !== before) touchedN = true;
    }
  });
  const orphans = entries.filter(e => !e.note_id);
  if (orphans.length) {
    const byDate = {};
    orphans.forEach(e => { (byDate[e.date] = byDate[e.date] || []).push(e); });
    Object.keys(byDate).forEach(date => {
      let note = notes.find(n => !n.deleted && n.date === date);
      if (!note) { note = { id: uid(), date, title: 'Pagi', shift: 'pagi', created_at: nowIso(), updated_at: nowIso(), deleted: 0 }; notes.push(note); touchedN = true; }
      else if (!note.shift) { note.shift = 'pagi'; touchedN = true; }
      byDate[date].forEach(e => { e.note_id = note.id; });
    });
    touchedE = true;
  }
  if (touchedE) saveEntries(entries);
  if (touchedN) saveNotes(notes);
  if (!localStorage.getItem(LS_PD)) saveProducts([]);
  if (!localStorage.getItem(LS_DP)) localStorage.setItem(LS_DP, '[]');
  if (!localStorage.getItem(LS_ST)) localStorage.setItem(LS_ST, '{}');
  // One-time: push existing local shop settings so other devices adopt them.
  if (localStorage.getItem(LS_S) && !localStorage.getItem(LS_SU)) {
    localStorage.setItem(LS_SU, nowIso());
    try { localStorage.setItem(LS_DSET, '1'); } catch (e) {}
  }
  seedProductsFromEntries();
  if (!localStorage.getItem(LS_MG)) {
    localStorage.setItem(LS_D, JSON.stringify(entries.map(e => e.id)));
    localStorage.setItem(LS_DN, JSON.stringify(notes.map(n => n.id)));
    localStorage.setItem(LS_DP, JSON.stringify(loadProducts().map(p => p.id)));
    localStorage.setItem(LS_DS, JSON.stringify(Object.keys(loadStates())));
    localStorage.setItem(LS_MG, '1');
  }
}

/* auto-fill quick products from item names already in sales entries
 * (so old notes' items appear as tappable products; runs on load + after sync) */
function seedProductsFromEntries() {
  try {
    const entries = loadEntries().filter(e => !e.deleted && e.item && String(e.item).trim());
    if (!entries.length) return;
    const prods = loadProducts();
    const known = new Set(prods.filter(p => !p.deleted).map(p => String(p.name).toLowerCase()));
    const lastPrice = {};
    entries.forEach(e => { lastPrice[String(e.item).trim()] = Number(e.price) || 0; });
    let added = 0;
    Object.keys(lastPrice).sort((a, b) => a.localeCompare(b)).forEach(name => {
      if (known.has(name.toLowerCase())) return;
      const now = nowIso(), id = uid();
      prods.push({ id, name, price: lastPrice[name], created_at: now, updated_at: now, deleted: 0 });
      markDirtyProduct(id);
      added++;
    });
    if (added) { saveProducts(prods); syncSoon(); }
  } catch (e) {}
}

/* writable note for new sales: one open note per date+shift,
 * so a day holds three notes (Pagi / Siang / Lembur). Old notes keep syncing. */
const SHIFT_ORDER = { pagi: 0, siang: 1, lembur: 2 };
function normShift(s) {
  const t = String(s ?? 'pagi').trim().toLowerCase();
  if (t === 'siang' || t === '2' || t === 'shift 2' || t === 'shift2') return 'siang';
  if (t === 'lembur' || t === '3' || t === 'shift 3' || t === 'shift3' || t === 'malam') return 'lembur';
  return 'pagi';
}
function shiftLabel(s) { const sh = normShift(s); return sh === 'siang' ? 'Siang' : sh === 'lembur' ? 'Lembur' : 'Pagi'; }
function shiftBadge(s) { const sh = normShift(s); return sh === 'siang' ? '🌤️ Siang' : sh === 'lembur' ? '🌙 Lembur' : '☀️ Pagi'; }
function writableNote(date, shift) {
  const sh = normShift(shift ?? viewShift);
  const day = loadNotes().filter(x => !x.deleted && x.date === date && normShift(x.shift) === sh)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const open = day.find(x => !isClosed(x.id));
  if (open) {
    // Heal old title ("Kasir") to shift title without breaking sync (bump updated_at).
    if (open.title !== shiftLabel(sh)) {
      const all = loadNotes();
      const i = all.findIndex(x => x.id === open.id);
      if (i >= 0) { all[i] = { ...all[i], title: shiftLabel(sh), shift: sh, updated_at: nowIso() }; saveNotes(all); markDirtyNote(open.id); open.title = shiftLabel(sh); }
    }
    return open;
  }
  const now = nowIso();
  const n = { id: uid(), date, title: shiftLabel(sh), shift: sh, created_at: now, updated_at: now, deleted: 0 };
  const all = loadNotes(); all.push(n); saveNotes(all); markDirtyNote(n.id);
  return n;
}
/* Close a receipt (note) and store fee-inclusive totals.
   One receipt = one payment method, so the snapshot records `payment`,
   `subtotal` (item sum, rounded), `fee` (0.7% when QRIS, else 0) and `total`
   (subtotal + fee). The old cash_total/qris_total snapshot is kept in sync so
   reports and locked totals never under-count. */
function closeReceipt(noteId, { subtotal, fee, total, count, payment, date, shift }) {
  const list = loadEntries().filter(e => !e.deleted && e.note_id === noteId);
  if (!list.length) return null;
  const now = nowIso();
  const states = loadStates();
  const pay = String(payment || 'cash').toLowerCase() === 'qris' ? 'qris' : 'cash';
  states[noteId] = {
    date: date || (list[0] && list[0].date) || '',
    shift: shift || (list[0] && list[0].shift) || 'pagi',
    closed: 1,
    subtotal: roundIdr(subtotal),
    fee: roundIdr(fee),
    total: roundIdr(total),
    cash_total: pay === 'cash' ? roundIdr(total) : 0,
    qris_total: pay === 'qris' ? roundIdr(total) : 0,
    payment: pay,
    count: count || list.length,
    closed_at: now,
    updated_at: now
  };
  localStorage.setItem(LS_ST, JSON.stringify(states));
  markDirtyState(noteId);
  return states[noteId];
}

function isClosed(id) { const st = loadStates()[id]; return !!(st && st.closed === 1); }
function closeNote(id) {
  const n = loadNotes().find(x => x.id === id && !x.deleted);
  if (!n) return;
  if (isClosed(id)) { toast('Sudah dikunci', 'info'); return; }
  const list = loadEntries().filter(e => !e.deleted && e.note_id === id);
  if (!list.length) { toast('Belum ada penjualan di catatan ini', 'err'); return; }
  const s = summarize(list);
  // One receipt = one payment method: use the payment of its entries.
  const pays = new Set(list.map(e => String(e.payment || 'cash').toLowerCase() === 'qris' ? 'qris' : 'cash'));
  const pay = pays.size === 1 ? [...pays][0] : 'cash';
  const r = receiptTotal(s.total, pay);
  const now = nowIso();
  const states = loadStates();
  states[id] = { date: n.date, shift: n.shift, closed: 1,
    subtotal: r.base, fee: r.fee, total: r.total,
    cash_total: pay === 'cash' ? r.total : 0,
    qris_total: pay === 'qris' ? r.total : 0,
    payment: pay, count: s.count, closed_at: now, updated_at: now };
  localStorage.setItem(LS_ST, JSON.stringify(states));
  markDirtyState(id);
  renderSell(); renderStats(); syncSoon();
  toast('Catatan dikunci 🔒 ' + money(r.total), 'ok');
  // Auto-send the locked shift's report to Telegram (best-effort, lock already saved).
  try {
    const sh = normShift(n.shift);
    postShiftReport(n.date, sh).then(ok => {
      toast(ok ? 'Laporan ' + shiftLabel(sh) + ' terkirim otomatis ✈️' : 'Kunci tersimpan, laporan gagal terkirim', ok ? 'ok' : 'err');
    });
  } catch (e) {}
}
function reopenNote(id) {
  const states = loadStates();
  if (!states[id]) return;
  if (!confirm('Buka lagi catatan ini?')) return;
  states[id] = { ...states[id], closed: 0, updated_at: nowIso() };
  localStorage.setItem(LS_ST, JSON.stringify(states));
  markDirtyState(id);
  renderSell(); renderStats(); syncSoon();
  toast('Catatan dibuka lagi', 'ok');
}

function toast(msg, type = 'info', ms = 2400) {
  const el = document.createElement('div');
  el.className = 'toast ' + type; el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = '.3s'; setTimeout(() => el.remove(), 320); }, ms);
}
function tickClock() {
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  $('todayLabel').textContent = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
setInterval(tickClock, 10000); tickClock();

/* ---------- tabs ---------- */
document.querySelectorAll('.bottomnav .tab[data-tab]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.bottomnav .tab').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  document.querySelectorAll('.tabpage').forEach(s => s.classList.add('hidden'));
  $('tab-' + b.dataset.tab).classList.remove('hidden');
  if (b.dataset.tab === 'stats') renderStats();
  if (b.dataset.tab === 'history') loadHistory();
  if (b.dataset.tab === 'products') renderProducts();
  window.scrollTo({ top: 0 });
}));

/* ---------- auth gate ---------- */
async function hashPin(pin) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('sn::' + pin));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    let h = 5381; const s = 'sn::' + pin;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'dj:' + h.toString(16);
  }
}
function authErr(m) { const e = $('authErr'); if (!m) { e.classList.add('hidden'); e.textContent = ''; return; } e.textContent = m; e.classList.remove('hidden'); }
function showAuth() { $('authScreen').classList.remove('hidden'); }
function hideAuth() { $('authScreen').classList.add('hidden'); authErr(null); }
function checkGate() {
  const saved = loadSettings();
  $('shopTitle').textContent = saved.shop_name;
  $('authShopName').textContent = saved.shop_name;
  setAuthShift(loadStoredShift());
  if (SITE_ENFORCED) {
    $('authSetupPane').classList.add('hidden'); $('authLoginPane').classList.remove('hidden');
    $('authHint').textContent = 'Toko ini dikunci — masukkan kunci situs.';
    if (sessionStorage.getItem('sn_unlocked') === '1') { hideAuth(); afterLogin(); return; }
    showAuth(); return;
  }
  if (!localStorage.getItem(LS_P)) {
    $('authSetupPane').classList.remove('hidden'); $('authLoginPane').classList.add('hidden');
    $('authHint').textContent = 'Baru pertama kali? Buat satu kunci privat.';
  } else if (sessionStorage.getItem('sn_unlocked') === '1') { hideAuth(); afterLogin(); return; }
  else { $('authSetupPane').classList.add('hidden'); $('authLoginPane').classList.remove('hidden'); }
  showAuth();
}
async function doSetup() {
  if (SITE_ENFORCED) { authErr('Kunci diatur di repo secret.'); return; }
  const a = $('setupKey').value.trim(), b = $('setupKey2').value.trim();
  if (a.length < 4) { authErr('Min. 4 karakter.'); return; }
  if (a !== b) { authErr('Tidak sama.'); return; }
  localStorage.setItem(LS_P, await hashPin(a));
  sessionKey = a; sessionStorage.setItem('sn_key', a); sessionStorage.setItem('sn_unlocked', '1');
  $('setupKey').value = ''; $('setupKey2').value = '';
  setShift(authShift);
  hideAuth(); afterLogin(); toast('Kunci dibuat ✓', 'ok');
}
async function doLogin() {
  const k = $('loginKey').value;
  if (!k) { authErr('Isi kunci.'); return; }
  const want = SITE_ENFORCED ? SITE_KEY_HASH : localStorage.getItem(LS_P);
  if ((await hashPin(k)) !== want) { authErr('Kunci salah.'); return; }
  $('loginKey').value = '';
  sessionKey = k; sessionStorage.setItem('sn_key', k); sessionStorage.setItem('sn_unlocked', '1');
  setShift(authShift);
  hideAuth(); afterLogin(); toast('Terbuka ✓ ' + shiftBadge(viewShift), 'ok');
}
function doLogout() {
  sessionStorage.removeItem('sn_unlocked'); sessionStorage.removeItem('sn_key');
  sessionKey = null;
  showAuth(); checkGate();
}
function afterLogin() {
  loadSettings(); refreshTitles(); migrate();
  viewDate = todayStr();
  viewShift = loadStoredShift();
  $('viewDate').value = viewDate;
  $('histMonth').value = todayStr().slice(0, 7);
  $('statMonth').value = todayStr().slice(0, 7);
  setShift(viewShift);
  renderAll(); syncNow();
}

/* ---------- settings ---------- */
function loadSettings() { try { Object.assign(settings, JSON.parse(localStorage.getItem(LS_S)) || {}); } catch (e) {} return settings; }
function refreshTitles() {
  $('shopTitle').textContent = settings.shop_name || 'My Sales Notes';
  $('authShopName').textContent = settings.shop_name || 'My Sales Notes';
  document.title = (settings.shop_name || 'My Sales Notes') + ' — Kasir';
  $('sShop').value = settings.shop_name || ''; $('sCur').value = settings.currency || 'Rp';
}
function saveSettings() {
  settings.shop_name = $('sShop').value.trim() || 'My Sales Notes';
  settings.currency = $('sCur').value.trim() || 'Rp';
  localStorage.setItem(LS_S, JSON.stringify(settings));
  localStorage.setItem(LS_SU, nowIso());
  try { localStorage.setItem(LS_DSET, '1'); } catch (e) {}
  refreshTitles(); renderAll(); syncSoon(); toast('Tersimpan ✓ — dikirim ke semua perangkat', 'ok');
}
async function changeKey() {
  if (SITE_ENFORCED) { toast('Kunci situs diatur di GitHub secret.', 'err'); return; }
  const o = $('kOld').value, n = $('kNew').value.trim();
  if (!o || n.length < 4) { toast('Kunci lama + baru (min 4) wajib', 'err'); return; }
  if ((await hashPin(o)) !== localStorage.getItem(LS_P)) { toast('Kunci lama salah', 'err'); return; }
  localStorage.setItem(LS_P, await hashPin(n));
  $('kOld').value = ''; $('kNew').value = ''; toast('Kunci diganti ✓', 'ok');
}

/* ---------- shared ---------- */
function summarize(list) {
  const s = { total: 0, count: list.length, cash_total: 0, cash_count: 0, qris_total: 0, qris_count: 0 };
  list.forEach(e => {
    s.total += Number(e.subtotal) || 0;
    // Normalise payment so "QRIS"/"QRIS " count as QRIS, not cash. Otherwise
    // cash + qris can lose or double-count money.
    const pay = String(e.payment == null ? 'cash' : e.payment).trim().toLowerCase();
    if (pay === 'qris') { s.qris_total += Number(e.subtotal) || 0; s.qris_count++; }
    else { s.cash_total += Number(e.subtotal) || 0; s.cash_count++; }
  });
  s.total = Math.round(s.total * 100) / 100;
  s.cash_total = Math.round(s.cash_total * 100) / 100;
  s.qris_total = Math.round(s.qris_total * 100) / 100;
  return s;
}
const dayEntries = date => loadEntries().filter(e => !e.deleted && e.date === date);
/* Payment toggle: the whole cart is one receipt and one method. Switching the
   toggle re-tags the existing cart in place - it never clears items. The single
   method is enforced at checkout (every line inherits payMethod), so a receipt
   can still not mix cash and QRIS. */
function setPay(p, opts) {
  payMethod = p === 'qris' ? 'qris' : 'cash';
  $('payCash').className = payMethod === 'cash' ? 'active-cash' : '';
  $('payQris').className = payMethod === 'qris' ? 'active-qris' : '';
  if (opts && opts.clearCart && cart.length) {
    cart.length = 0;
  }
  renderCart();
}
function setAuthShift(s) {
  authShift = normShift(s);
  try { localStorage.setItem(LS_SH, authShift); } catch (e) {}
  if ($('authShiftPagi')) $('authShiftPagi').className = authShift === 'pagi' ? 'active-shift' : '';
  if ($('authShiftSiang')) $('authShiftSiang').className = authShift === 'siang' ? 'active-shift' : '';
  if ($('authShiftLembur')) $('authShiftLembur').className = authShift === 'lembur' ? 'active-shift' : '';
}
function loadStoredShift() {
  try {
    const ss = sessionStorage.getItem(SS_SH);
    if (ss) return normShift(ss);
    const ls = localStorage.getItem(LS_SH);
    if (ls) return normShift(ls);
  } catch (e) {}
  return 'pagi';
}
function setShift(s) {
  viewShift = normShift(s);
  authShift = viewShift;
  try {
    sessionStorage.setItem(SS_SH, viewShift);
    localStorage.setItem(LS_SH, viewShift);
  } catch (e) {}
  setAuthShift(viewShift);
  if ($('activeShiftLabel')) $('activeShiftLabel').textContent = shiftBadge(viewShift);
  try { if (viewDate) renderSell(); } catch (e) {}
}

/* ---------- SELL ---------- */
function safe(fn) { try { fn(); } catch (e) { try { console.warn(e); } catch (_) {} } }
function renderAll() { safe(renderSell); safe(renderProducts); safe(renderStats); safe(loadHistory); safe(loadHeader); }
function loadHeader() {
  const t = summarize(dayEntries(todayStr()));
  $('stToday').textContent = money(t.total);
}
let quickSellQuery = '';
const QUICK_LIMIT = 8;
/* how often each item was sold (by qty), used to pick the quickest products */
function productUsage() {
  const freq = {};
  try {
    loadEntries().filter(e => !e.deleted && e.item).forEach(e => {
      const k = String(e.item).trim().toLowerCase();
      if (!k) return;
      freq[k] = (freq[k] || 0) + (Number(e.qty) || 1);
    });
  } catch (e) {}
  return freq;
}
function renderQuickSell() {
  if (!$('quickSellList') || !$('quickSellEmpty')) return;
  const all = loadProducts().filter(p => !p.deleted);
  const q = (quickSellQuery || '').toLowerCase().trim();
  const freq = productUsage();
  const byUse = (a, b) => {
    const fa = freq[String(a.name).toLowerCase()] || 0;
    const fb = freq[String(b.name).toLowerCase()] || 0;
    return fb - fa || a.name.localeCompare(b.name);
  };
  const listEl = $('quickSellList');
  const emptyEl = $('quickSellEmpty');
  listEl.innerHTML = '';
  const hasAny = all.length > 0;
  emptyEl.classList.toggle('hidden', hasAny);
  if (!hasAny) return;
  /* efficient: no search -> only the most-used products (not the whole catalog);
   * typing a query searches the full catalog. */
  const prods = q
    ? all.filter(p => String(p.name).toLowerCase().includes(q)).sort(byUse)
    : all.slice().sort(byUse).slice(0, QUICK_LIMIT);
  if (prods.length === 0) {
    const note = document.createElement('div');
    note.className = 'muted small';
    note.style.padding = '8px 4px';
    note.textContent = 'Tidak ada produk cocok dengan pencarian';
    listEl.appendChild(note);
    return;
  }
  prods.forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qchip';
    b.textContent = p.name;
    b.title = money(p.price);
    b.addEventListener('click', () => {
      addToCart(p.name, 1, p.price);
      // brief pressed state so the tap is visibly registered
      b.classList.add('added');
      setTimeout(() => b.classList.remove('added'), 600);
      try { if ($('cartList')) $('cartList').scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    });
    listEl.appendChild(b);
  });
  if (!q && all.length > prods.length) {
    const hint = document.createElement('div');
    hint.className = 'muted small';
    hint.style.flexBasis = '100%';
    hint.style.padding = '6px 4px';
    hint.textContent = '+' + (all.length - prods.length) + ' produk lain — ketik untuk cari';
    listEl.appendChild(hint);
  }
}

function renderSell() {
  renderQuickSell();
  renderCart();
  renderSellChart();
  const list = dayEntries(viewDate || todayStr());
  const s = summarize(list);
  $('totalLabel').textContent = 'Total · ' + (viewDate || todayStr());
  $('salesDate').textContent = '· ' + (viewDate || todayStr());
  $('dayTotal').textContent = money(s.total);
  $('cashTotal').textContent = money(s.cash_total); $('cashCount').textContent = s.cash_count;
  $('qrisTotal').textContent = money(s.qris_total); $('qrisCount').textContent = s.qris_count;
  $('dayCount').textContent = s.count;
  // Per-shift breakdown (Pagi / Siang / Lembur) for the viewed day.
  try {
    const byId = {};
    loadNotes().forEach(n => { byId[n.id] = n; });
    const sums = { pagi: { t: 0, c: 0 }, siang: { t: 0, c: 0 }, lembur: { t: 0, c: 0 } };
    list.forEach(e => {
      const n = byId[e.note_id];
      const sh = normShift(n ? n.shift : 'pagi');
      sums[sh].t += e.subtotal; sums[sh].c++;
    });
    const el = $('shiftTotals');
    if (el) el.textContent = `☀️ Pagi: ${money(sums.pagi.t)} (${sums.pagi.c}) · 🌤️ Siang: ${money(sums.siang.t)} (${sums.siang.c}) · 🌙 Lembur: ${money(sums.lembur.t)} (${sums.lembur.c})`;
  } catch (e) {}
  try {
    const hint = $('shareHint');
    if (hint) {
      const se = shiftEntries(viewDate || todayStr(), viewShift);
      const ss = summarize(se);
      hint.textContent = shiftBadge(viewShift) + ' · ' + (viewDate || todayStr()) + ' · ' + money(ss.total) + ' (' + ss.count + ' sales) — yang dibagikan hanya shift ini.';
    }
  } catch (e) {}
  try {
    const al = $('activeShiftLabel');
    if (al) al.textContent = shiftBadge(viewShift);
  } catch (e) {}
  renderDayList(list); loadHeader();
}
/* ---------- receipt cart ---------- */
/* A receipt is ONE note for date+shift, and ONE payment method (Cash OR QRIS).
   Lines accumulate in `cart`; "Buat struk" writes them all to the note and
   closes it, so a second receipt in the same shift starts a new note. */
const QRIS_FEE_RATE = 0.007;
const cart = []; // [{ item, qty, price }]

/* Round half-up to whole rupiah. 438.75 -> 439, 438.20 -> 438. */
function roundIdr(n) {
  const x = Number(n || 0);
  return x >= 0 ? Math.floor(x + 0.5) : -Math.floor(-x + 0.5);
}
/* Fee on a QRIS receipt: 0.7% of the rounded subtotal, rounded to rupiah. */
function qrisFee(subtotal) {
  return roundIdr(roundIdr(subtotal) * QRIS_FEE_RATE);
}
/* Total for a receipt: Cash = subtotal, QRIS = subtotal + fee. */
function receiptTotal(subtotal, payment) {
  const base = roundIdr(subtotal);
  const fee = String(payment).toLowerCase() === 'qris' ? qrisFee(subtotal) : 0;
  return { base, fee, total: base + fee };
}

function cartSubtotal() {
  return cart.reduce((a, l) => a + Math.round(l.qty * l.price * 100) / 100, 0);
}

function renderCart() {
  const box = $('cartList');
  if (!box) return;
  box.innerHTML = '';
  const has = cart.length > 0;
  const sub = cartSubtotal();
  const r = receiptTotal(sub, payMethod);
  $('cartEmpty').classList.toggle('hidden', has);
  $('btnCheckout').disabled = !has;
  $('btnClearCart').classList.toggle('hidden', !has);
  $('cartSub').textContent = money(r.base);
  $('cartFeeRow').classList.toggle('hidden', payMethod !== 'qris' || r.fee === 0);
  $('cartFee').textContent = money(r.fee);
  $('cartTotal').textContent = money(r.total);
  // Penjualan drop-down mirrors the cart on EVERY render (incl. empty), so it
  // never shows a stale total after checkout or clearing.
  renderDetail(r);
  if (!has) return;
  cart.forEach((l, i) => {
    const row = document.createElement('div');
    row.className = 'cart-row';
    const name = document.createElement('div');
    name.className = 'cart-name';
    name.textContent = l.item;
    const qty = document.createElement('div');
    qty.className = 'cart-qty';
    qty.textContent = '× ' + l.qty;
    const price = document.createElement('div');
    price.className = 'cart-price';
    price.textContent = money(Math.round(l.qty * l.price * 100) / 100);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn small ghost';
    del.textContent = '✕';
    del.title = 'Hapus dari struk';
    del.addEventListener('click', () => { cart.splice(i, 1); renderCart(); });
    row.append(name, qty, price, del);
    box.appendChild(row);
  });
}

/* Receipt detail drop-down on the Penjualan list. Open/closed is local to the
   device; the totals always mirror the cart. */
function detailOpen() {
  const body = $('receiptDetailBody');
  return !!(body && !body.classList.contains('hidden'));
}
function setDetailOpen(open) {
  const body = $('receiptDetailBody');
  if (!body) return;
  body.classList.toggle('hidden', !open);
  const chev = $('receiptDetailChevron');
  if (chev) chev.textContent = open ? '▴' : '▾';
}
function renderDetail(r) {
  const list = $('detailCartList');
  if (list) {
    list.innerHTML = '';
    cart.forEach(l => {
      const row = document.createElement('div');
      row.className = 'cart-row';
      const name = document.createElement('div');
      name.className = 'cart-name';
      name.textContent = l.item;
      const qty = document.createElement('div');
      qty.className = 'cart-qty';
      qty.textContent = '× ' + l.qty;
      const price = document.createElement('div');
      price.className = 'cart-price';
      price.textContent = money(Math.round(l.qty * l.price * 100) / 100);
      row.append(name, qty, price);
      list.appendChild(row);
    });
  }
  const empty = $('detailEmpty');
  if (empty) empty.classList.toggle('hidden', cart.length > 0);
  $('detailSub').textContent = money(r.base);
  $('detailFeeRow').classList.toggle('hidden', payMethod !== 'qris' || r.fee === 0);
  $('detailFee').textContent = money(r.fee);
  $('detailTotal').textContent = money(r.total);
  const sh = $('receiptDetailShift');
  if (sh) sh.textContent = shiftBadge(viewShift);
  const tot = $('receiptDetailTotal');
  if (tot) tot.textContent = money(r.total);
  const chev = $('receiptDetailChevron');
  if (chev) chev.textContent = detailOpen() ? '▴' : '▾';
}


function findProductByName(name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  const all = loadProducts().filter(p => !p.deleted);
  return all.find(p => String(p.name).trim().toLowerCase() === q)
      || all.find(p => String(p.name).trim().toLowerCase().startsWith(q))
      || null;
}

function addToCart(item, qty, price) {
  const name = String(item || '').trim();
  const q = Math.floor(Number(qty || 0));
  const pr = Number(price);
  if (!name) { toast('Nama barang wajib', 'err'); return; }
  if (!(q > 0)) { toast('Qty harus > 0', 'err'); return; }
  if (!isFinite(pr) || pr < 0) { toast('Harga wajib (0 boleh)', 'err'); return; }
  cart.push({ item: name, qty: q, price: pr });
  renderCart();
  toast(name + ' × ' + q + ' ditambahkan', 'ok', 1200);
}

/* called from the quick-product chips: tap adds to the receipt */
function fillForm(name, price) {
  addToCart(name, 1, price);
}

function openNoteFor(date, shift) {
  // One receipt = one note. If the shift already has a CLOSED note, start a
  // NEW note rather than refusing — otherwise a second receipt in the same
  // shift would be blocked forever.
  const sh = normShift(shift ?? viewShift);
  const day = loadNotes().filter(x => !x.deleted && x.date === date && normShift(x.shift) === sh)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const open = day.find(x => !isClosed(x.id));
  if (open) return open;
  return writableNote(date, sh);
}

function checkout() {
  if (!cart.length) { toast('Struk masih kosong', 'err'); return; }
  const note = openNoteFor(viewDate, viewShift);
  if (!note) {
    toast('Shift ini sudah dikunci 🔒 — buka catatan itu atau pilih shift lain', 'err', 3200);
    renderCart();
    return;
  }
  const now = nowIso();
  const sub = cartSubtotal();
  const r = receiptTotal(sub, payMethod);
  const all = loadEntries();
  let added = 0;
  cart.forEach(l => {
    const lineSub = Math.round(l.qty * l.price * 100) / 100;
    const id = uid();
    all.push({ id, note_id: note.id, date: viewDate, item: l.item, qty: l.qty,
               price: l.price, subtotal: lineSub, payment: payMethod, note: '',
               created_at: now, updated_at: now, deleted: 0 });
    markDirty(id);
    added++;
  });
  saveEntries(all);
  // Close this receipt and snapshot the fee-inclusive totals. One receipt =
  // one payment method, so cash_total/qris_total hold only this method.
  const closed = closeReceipt(note.id, { subtotal: r.base, fee: r.fee, total: r.total,
                                        count: added, payment: payMethod, date: viewDate, shift: viewShift });
  cart.length = 0;
  renderCart();
  renderSell(); renderStats();
  toast(added + ' baris → struk ' + shiftLabel(viewShift) + ' · ' +
        money(payMethod === 'qris' ? r.total : r.base) +
        (payMethod === 'qris' ? ' (termasuk biaya QRIS)' : ''), 'ok', 1800);
  syncSoon();
  if (closed) {
    try {
      const sh = normShift(note.shift);
      postShiftReport(viewDate, sh).then(ok => {
        toast(ok ? 'Laporan terkirim otomatis ✈️' : 'Struk tersimpan, laporan gagal terkirim', ok ? 'ok' : 'err');
      });
    } catch (e) {}
  }
}

// Backwards-compatible name: any leftover caller now adds to cart.
function saveManual() { checkout(); }
function renderDayList(list) {
  const box = $('entries'); box.innerHTML = '';
  $('entriesEmpty').classList.toggle('hidden', list.length > 0);
  const byId = {};
  loadNotes().forEach(n => { byId[n.id] = n; });
  const groups = {};
  list.forEach(e => { const k = e.note_id || ''; (groups[k] = groups[k] || []).push(e); });
  Object.keys(groups)
    .sort((a, b) => {
      const na = byId[a], nb = byId[b];
      const sa = na ? normShift(na.shift) : 'pagi', sb = nb ? normShift(nb.shift) : 'pagi';
      if (sa !== sb) return (SHIFT_ORDER[sa] ?? 0) - (SHIFT_ORDER[sb] ?? 0);
      return String(na ? na.created_at : '').localeCompare(String(nb ? nb.created_at : ''));
    })
    .forEach(nid => {
      const n = byId[nid];
      const items = groups[nid].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const s = summarize(items);
      const st = nid ? loadStates()[nid] : null;
      const locked = !!(nid && isClosed(nid));
      const badge = n ? shiftBadge(n.shift) : '☀️ Pagi';
      // Locked receipt totals include the QRIS fee (subtotal + fee), so show
      // the snapshot rather than the raw line sum.
      const shown = (locked && st && st.total != null)
        ? { total: st.total, count: st.count || items.length }
        : s;
      const sec = document.createElement('div');
      sec.className = 'note-sec';
      const head = document.createElement('div');
      head.className = 'note-sec-head';
      const titleText = (n && n.title && n.title !== shiftLabel(n.shift)) ? n.title : shiftLabel(n.shift);
      const titleEl = document.createElement('span');
      titleEl.className = 'ns-title';
      titleEl.innerHTML = `${locked ? '🔒' : '📝'} ${esc(titleText)}`;
      const metaEl = document.createElement('span');
      metaEl.className = 'ns-meta';
      metaEl.textContent = `${items.length} item · ${money(shown.total)}` +
        ((locked && st && st.fee) ? ` (termasuk biaya QRIS ${money(st.fee)})` : '');
      head.appendChild(titleEl);
      head.appendChild(metaEl);
      if (nid && n) {
        const lb = document.createElement('button');
        lb.className = 'btn small ghost';
        lb.textContent = locked ? 'Buka' : '🔒 Kunci';
        lb.addEventListener('click', () => { locked ? reopenNote(nid) : closeNote(nid); });
        head.appendChild(lb);
      }
      sec.appendChild(head);
      const itemsBox = document.createElement('div');
      itemsBox.className = 'note-sec-items';
      sec.appendChild(itemsBox);
      items.forEach(e => {
        const d = document.createElement('div');
        d.className = 'entry';
        d.innerHTML = `<div><div class="ename">${esc(e.item)}</div>
          <div class="emeta">${e.qty} × ${esc(money(e.price))} · <span class="paybadge ${e.payment}">${e.payment === 'qris' ? 'QRIS' : 'Cash'}</span></div></div>
          <div class="esub">${esc(money(e.subtotal))}</div>
          ${locked ? '' : '<div class="eactions"><button class="btn small ghost">Hapus</button></div>'}`;
        if (!locked) d.querySelector('button').addEventListener('click', () => delEntry(e.id));
        itemsBox.appendChild(d);
      });
      box.appendChild(sec);
    });
}
function delEntry(id) {
  if (!confirm('Hapus penjualan ini?')) return;
  const all = loadEntries();
  const i = all.findIndex(e => e.id === id);
  if (i < 0) return;
  if (all[i].note_id && isClosed(all[i].note_id)) { toast('Catatan dikunci 🔒 — buka dulu untuk menghapus', 'err'); return; }
  all[i] = { ...all[i], deleted: 1, updated_at: nowIso() };
  saveEntries(all); markDirty(id);
  renderSell(); renderStats(); syncSoon(); toast('Dihapus', 'ok');
}

/* ---------- PRODUCTS ---------- */
let bulkMode = false;
const selectedPids = new Set();
function renderProducts() {
  if (!$('productList')) return;
  const list = loadProducts().filter(p => !p.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const box = $('productList'); box.innerHTML = '';
  $('productEmpty').classList.toggle('hidden', list.length > 0);
  [...selectedPids].forEach(id => { if (!list.some(p => p.id === id)) selectedPids.delete(id); });
  list.forEach(p => {
    const d = document.createElement('div');
    const selected = selectedPids.has(p.id);
    d.className = 'pcard' + (bulkMode ? ' selecting' : '') + (selected ? ' selected' : '');
    if (bulkMode) {
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'pcheck'; cb.checked = selected;
      d.appendChild(cb);
    }
    const info = document.createElement('div');
    info.className = 'pinfo';
    info.innerHTML = `<b>${esc(p.name)}</b><small>${esc(money(p.price))}</small>`;
    d.appendChild(info);
    if (bulkMode) {
      d.addEventListener('click', () => toggleSelectProduct(p.id));
    } else {
      const act = document.createElement('div');
      act.className = 'pact';
      act.innerHTML = `<button class="btn small">＋</button><button class="btn small ghost">✏️</button><button class="btn small ghost">🗑</button>`;
      const [bAdd, bEdit, bDel] = act.querySelectorAll('button');
      bAdd.addEventListener('click', () => {
        fillForm(p.name, p.price);
        document.querySelector('.bottomnav .tab[data-tab=sell]').click();
      });
      bEdit.addEventListener('click', () => {
        editPid = p.id; $('editPid').value = p.id;
        $('pName').value = p.name; $('pPrice').value = p.price;
        $('btnSaveProduct').textContent = '💾 Update';
        $('btnCancelProduct').classList.remove('hidden');
        $('pName').focus();
      });
      bDel.addEventListener('click', () => delProduct(p.id));
      d.appendChild(act);
    }
    box.appendChild(d);
  });
  updateBulkBar();
}
function setBulkMode(on) {
  bulkMode = on === undefined ? !bulkMode : !!on;
  if (!bulkMode) selectedPids.clear();
  const bar = $('bulkBar'); if (bar) bar.classList.toggle('hidden', !bulkMode);
  const btn = $('btnBulkMode');
  if (btn) btn.textContent = bulkMode ? '✅ Selesai' : '✅ Pilih banyak';
  renderProducts();
}
function toggleSelectProduct(id) {
  if (selectedPids.has(id)) selectedPids.delete(id); else selectedPids.add(id);
  renderProducts();
}
function updateBulkBar() {
  const n = selectedPids.size;
  const total = loadProducts().filter(p => !p.deleted).length;
  const all = $('bulkAll');
  if (all) { all.checked = n > 0 && n === total; all.indeterminate = n > 0 && n < total; }
  const del = $('btnBulkDelete');
  if (del) { del.disabled = n === 0; del.textContent = '🗑 Hapus (' + n + ')'; }
}
function bulkToggleAll(checked) {
  const list = loadProducts().filter(p => !p.deleted);
  selectedPids.clear();
  if (checked) list.forEach(p => selectedPids.add(p.id));
  renderProducts();
}
function bulkDelete() {
  if (!selectedPids.size) return;
  const n = selectedPids.size;
  if (!confirm('Hapus ' + n + ' produk terpilih?')) return;
  const list = loadProducts(), now = nowIso();
  list.forEach(p => { if (selectedPids.has(p.id)) { p.deleted = 1; p.updated_at = now; markDirtyProduct(p.id); } });
  saveProducts(list);
  selectedPids.clear();
  renderProducts(); renderQuickSell(); syncSoon();
  toast(n + ' produk dihapus', 'ok');
}

/* ---------- duplicate-name cleanup ---------- */
let dupSelected = new Set();
function productDuplicateGroups() {
  const map = {};
  loadProducts().filter(p => !p.deleted).forEach(p => {
    const k = String(p.name || '').trim().toLowerCase();
    (map[k] = map[k] || []).push(p);
  });
  return Object.keys(map).map(k => map[k]).filter(g => g.length > 1)
    .sort((a, b) => b.length - a.length || String(a[0].name).localeCompare(String(b[0].name)));
}
function openModal(title) {
  const m = $('modal'); if (!m) return;
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = '';
  $('modalFoot').innerHTML = '';
  $('modalFoot').classList.add('hidden');
  m.classList.remove('hidden');
}
function closeModal() { const m = $('modal'); if (m) m.classList.add('hidden'); }

/* ---------- add-item modal ---------- */
function openAddItemModal() {
  openModal('➕ Tambah ke struk');
  const body = $('modalBody');
  const products = loadProducts().filter(p => !p.deleted);
  const opts = products.slice(0, 200)
    .map(p => `<option value="${esc(p.name)}" data-price="${Number(p.price)||0}">`)
    .join('');
  body.innerHTML = `
    <label class="lbl">Nama barang *
      <input id="mItem" list="mProductList" placeholder="ketik atau pilih produk" autocomplete="off">
      <datalist id="mProductList">${opts}</datalist>
    </label>
    <div class="form-2col">
      <label class="lbl">Qty *
        <input id="mQty" type="number" min="1" step="1" value="1" inputmode="numeric">
      </label>
      <label class="lbl">Harga *
        <input id="mPrice" type="number" min="0" step="any" placeholder="0" inputmode="decimal">
      </label>
    </div>
    <p class="muted tiny" id="mHint">Pilih nama dari daftar agar harga terisi otomatis.</p>
  `;
  const foot = $('modalFoot');
  foot.classList.remove('hidden');
  foot.innerHTML = `<button id="mAdd" class="btn primary">＋ Tambah ke struk</button>
    <button id="mCancel" class="btn ghost">Batal</button>`;

  const nameEl = $('mItem'), qtyEl = $('mQty'), priceEl = $('mPrice'), hint = $('mHint');

  // auto-fill price/qty when a product is picked from the datalist
  nameEl.addEventListener('input', () => {
    const p = findProductByName(nameEl.value);
    if (!p) { hint.textContent = 'Produk tidak ditemukan — isi harga manual.'; return; }
    qtyEl.value = qtyEl.value || 1;
    priceEl.value = p.price;
    hint.textContent = 'Harga produk: ' + money(p.price);
  });
  nameEl.addEventListener('change', () => {
    const p = findProductByName(nameEl.value);
    if (p) { priceEl.value = p.price; }
  });

  const submit = () => {
    const name = nameEl.value.trim();
    const qty = Math.floor(Number(qtyEl.value || 0));
    const price = Number(priceEl.value);
    if (!name) { toast('Nama barang wajib', 'err'); nameEl.focus(); return; }
    if (!(qty > 0)) { toast('Qty harus > 0', 'err'); qtyEl.focus(); return; }
    if (!isFinite(price) || price < 0) { toast('Harga wajib (0 boleh)', 'err'); priceEl.focus(); return; }
    addToCart(name, qty, price);
    closeModal();
    // keep the modal handy for the next line: reset and reopen? -> close is clearer
    toast(name + ' × ' + qty + ' masuk struk', 'ok', 1500);
  };
  $('mAdd').addEventListener('click', submit);
  $('mCancel').addEventListener('click', closeModal);
  nameEl.focus();
}
function openDuplicates() {
  dupSelected = new Set();
  openModal('🧬 Produk nama ganda');
  const body = $('modalBody');
  const groups = productDuplicateGroups();
  if (!groups.length) {
    body.innerHTML = '<p class="muted small" style="padding:6px 2px">Tidak ada produk dengan nama kembar 👍</p>';
    return;
  }
  const note = document.createElement('p');
  note.className = 'muted small';
  note.textContent = 'Nama yang sama digabung. Centang produk yang mau dihapus, lalu tekan Hapus terpilih.';
  body.appendChild(note);
  groups.forEach(g => {
    const sec = document.createElement('div');
    sec.className = 'dup-group';
    const head = document.createElement('div');
    head.className = 'dup-head';
    head.innerHTML = `<b>${esc(g[0].name)}</b> <span class="muted small">×${g.length}</span>`;
    sec.appendChild(head);
    g.forEach(p => {
      const row = document.createElement('label');
      row.className = 'dup-row';
      row.innerHTML = `<input type="checkbox" data-pid="${esc(p.id)}">
        <span class="dup-name">${esc(p.name)}</span>
        <span class="dup-price">${esc(money(p.price))}</span>
        <span class="muted small">${esc(String(p.created_at || '').slice(0, 10))}</span>`;
      const cb = row.querySelector('input');
      cb.checked = dupSelected.has(p.id);
      cb.addEventListener('change', () => { cb.checked ? dupSelected.add(p.id) : dupSelected.delete(p.id); updateDupFoot(); });
      sec.appendChild(row);
    });
    body.appendChild(sec);
  });
  const foot = $('modalFoot');
  foot.classList.remove('hidden');
  foot.innerHTML = `<button id="btnDupDelete" class="btn small primary" disabled>🗑 Hapus terpilih (0)</button>`;
  $('btnDupDelete').addEventListener('click', deleteDupSelected);
}
function updateDupFoot() {
  const b = $('btnDupDelete');
  if (b) { b.disabled = dupSelected.size === 0; b.textContent = '🗑 Hapus terpilih (' + dupSelected.size + ')'; }
}
function deleteDupSelected() {
  if (!dupSelected.size) return;
  const n = dupSelected.size;
  if (!confirm('Hapus ' + n + ' produk terpilih?')) return;
  const list = loadProducts(), now = nowIso();
  list.forEach(p => { if (dupSelected.has(p.id)) { p.deleted = 1; p.updated_at = now; markDirtyProduct(p.id); } });
  saveProducts(list);
  dupSelected.clear();
  closeModal();
  renderProducts(); renderQuickSell(); syncSoon();
  toast(n + ' produk dihapus', 'ok');
}
function saveProduct() {
  const name = $('pName').value.trim().slice(0, 100);
  const price = Number($('pPrice').value);
  if (!name) { toast('Nama produk wajib', 'err'); return; }
  if (!isFinite(price) || price < 0) { toast('Harga wajib', 'err'); return; }
  const list = loadProducts();
  const now = nowIso();
  if (editPid) {
    const i = list.findIndex(p => p.id === editPid);
    if (i >= 0) { list[i] = { ...list[i], name, price, updated_at: now, deleted: 0 }; markDirtyProduct(editPid); }
    toast('Produk diupdate ✓', 'ok');
  } else {
    const id = uid();
    list.push({ id, name, price, created_at: now, updated_at: now, deleted: 0 });
    markDirtyProduct(id);
    toast(name + ' ditambah ✓', 'ok');
  }
  saveProducts(list); cancelProductForm(); renderProducts(); syncSoon();
}
function cancelProductForm() {
  editPid = null; $('editPid').value = '';
  $('pName').value = ''; $('pPrice').value = '';
  $('btnSaveProduct').textContent = '💾 Simpan';
  $('btnCancelProduct').classList.add('hidden');
}
function delProduct(id) {
  const p = loadProducts().find(x => x.id === id);
  if (!p) return;
  if (!confirm(`Hapus "${p.name}"?`)) return;
  const list = loadProducts();
  const i = list.findIndex(x => x.id === id);
  list[i] = { ...list[i], deleted: 1, updated_at: nowIso() };
  saveProducts(list); markDirtyProduct(id);
  renderProducts(); syncSoon(); toast('Produk dihapus', 'ok');
}

/* ---------- STATS ---------- */
function renderStats() {
  if (!$('statMonth')) return;
  const m = $('statMonth').value || todayStr().slice(0, 7);
  $('statsLabel').textContent = 'Periode ' + m;
  const all = loadEntries().filter(e => !e.deleted);
  const t = summarize(all.filter(e => e.date === todayStr()));
  const mo = all.filter(e => e.date.slice(0, 7) === m);
  const ms = summarize(mo);
  const days = new Set(mo.map(e => e.date)).size;
  // Average per day. Default = days with sales. Set statAvgMode.checked (or
  // window.__STAT_AVG_CALENDAR__) to divide by every calendar day in the month.
  const divisor = ($('statAvgMode') && $('statAvgMode').checked) || window.__STAT_AVG_CALENDAR__
    ? new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate()
    : days;
  $('statToday').textContent = money(t.total);
  $('statMonthTotal').textContent = money(ms.total);
  $('statAvg').textContent = money(divisor ? ms.total / divisor : 0);
  $('statCash').textContent = money(ms.cash_total);
  $('statQris').textContent = money(ms.qris_total);
  $('statCount').textContent = ms.count + ' trx';
  const tot = ms.cash_total + ms.qris_total;
  const cp = tot ? Math.round(ms.cash_total / tot * 100) : 0;
  $('splitCashBar').style.width = cp + '%'; $('splitQrisBar').style.width = (100 - cp) + '%';
  $('splitLabel').textContent = tot
    ? `Cash ${cp}% · QRIS ${100 - cp}%`
    : 'Belum ada penjualan di periode ini';
  // last 7 days: bars = earnings (Rp), line = sales count (trx)
  const labels = [], vals = [], counts = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = localDay(d);
    const dayList = all.filter(e => e.date === ds);
    labels.push(`${ds.slice(5)}`); // MM-DD so month rollover is unambiguous
    vals.push(dayList.reduce((a, e) => a + (Number(e.subtotal) || 0), 0));
    counts.push(dayList.length);
  }
  drawBars($('chartWeek'), vals, labels, counts, () => msTotal());
  // best sellers
  const byItem = {};
  mo.forEach(e => {
    const key = String(e.item == null ? '' : e.item).trim().toLowerCase();
    if (!key) return;
    if (!byItem[key]) byItem[key] = { qty: 0, total: 0, label: String(e.item) };
    byItem[key].qty += Number(e.qty) || 0;
    byItem[key].total += Number(e.subtotal) || 0;
  });
  const top = Object.entries(byItem).sort((a, b) => b[1].total - a[1].total).slice(0, 5);
  const bl = $('bestList'); bl.innerHTML = top.length ? '' : '<p class="muted small">Belum ada data bulan ini.</p>';
  top.forEach(([k, v]) => {
    const r = document.createElement('div');
    r.className = 'best-row';
    r.innerHTML = `<span>${esc(v.label)} <small class="muted">×${v.qty}</small></span><b>${esc(money(Math.round(v.total * 100) / 100))}</b>`;
    bl.appendChild(r);
  });
}
function msTotal() {
  const m = ($('statMonth') && $('statMonth').value) || todayStr().slice(0, 7);
  return summarize(loadEntries().filter(e => !e.deleted && e.date.slice(0, 7) === m)).total;
}

/* Penjualan tab: 7-day bar chart. Tapping a bar opens a popup with that
   day's receipts; tapping a receipt opens its item detail. */
function drawSalesChart(cv, days) {
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 320, H = 160;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  const nums = days.map(d => Number(d.total) || 0);
  const max = Math.max(...nums, 0);
  const n = days.length, bw = (W - 20) / n;
  const plotH = H - 46;
  const hits = [];
  days.forEach((d, i) => {
    const v = nums[i];
    const h = v > 0 ? Math.max(6, (v / max) * plotH) : 0;
    const x = 10 + i * bw + bw * 0.18, w = bw * 0.64;
    const y = H - 26 - h;
    const active = v > 0;
    ctx.fillStyle = active ? '#24314f' : '#1b2233';
    if (h > 0) {
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, 5); ctx.fill(); }
      else ctx.fillRect(x, y, w, h);
      // highlight hovered-ish: brighter for today
      if (d.isToday) { ctx.strokeStyle = '#34d399'; ctx.lineWidth = 2; ctx.stroke(); }
    } else {
      ctx.strokeStyle = '#3b4460'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, H - 26); ctx.lineTo(x + w, H - 26); ctx.stroke();
    }
    ctx.fillStyle = '#8b96b3'; ctx.font = '10px Inter,system-ui'; ctx.textAlign = 'center';
    ctx.fillText(d.label, x + w / 2, H - 10);
    hits.push({ x0: x - 4, x1: x + w + 4, y0: H - 30, y1: H - 6, date: d.date, total: v });
  });
  // hit areas for tapping
}
/* Hit areas are DOM buttons (#chartBars) overlayed on the canvas; drawing
   just renders bars/labels and records each bar's box for layout. */

/* Show a popup: for a given date, list that day's receipts; tapping a receipt
   shows its item detail in the same modal. */
function openDayPopup(date) {
  const byId = {};
  loadNotes().forEach(n => { byId[n.id] = n; });
  const entries = loadEntries().filter(e => !e.deleted && e.date === date);
  const groups = {};
  entries.forEach(e => { (groups[e.note_id || ''] = groups[e.note_id || ''] || []).push(e); });
  const ids = Object.keys(groups).sort((a, b) => {
    const na = byId[a], nb = byId[b];
    return String(na ? na.created_at : '').localeCompare(String(nb ? nb.created_at : ''));
  });
  const title = 'Penjualan ' + date;
  openModal(title);
  const body = $('modalBody');
  if (!ids.length) {
    body.innerHTML = '<p class="muted small">Belum ada penjualan pada tanggal ini.</p>';
    return;
  }
  body.innerHTML = '';
  ids.forEach(nid => {
    const n = byId[nid];
    const items = groups[nid].slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const s = summarize(items);
    const st = loadStates()[nid];
    const locked = isClosed(nid);
    const total = (locked && st && st.total != null) ? st.total : s.total;
    const fee = (locked && st && st.fee) ? st.fee : 0;
    const badge = n ? shiftBadge(n.shift) : '☀️ Pagi';
    const head = document.createElement('div');
    head.className = 'receipt-popup-head';
    head.innerHTML = `<b>${locked ? '🔒' : '📝'} ${esc(n ? n.title : 'Catatan')} · ${esc(badge)}</b>
      <span>${items.length} item · ${esc(money(total))}${fee ? ` <span class="muted tiny">(+biaya QRIS Rp ${money(fee)})</span>` : ''}</span>`;
    head.style.cursor = 'pointer';
    const list = document.createElement('div');
    list.className = 'receipt-popup-items hidden';
    const renderItems = () => {
      list.innerHTML = '';
      items.forEach(e => {
        const row = document.createElement('div');
        row.className = 'entry';
        row.innerHTML = `<div><div class="ename">${esc(e.item)}</div>
          <div class="emeta">${e.qty} × ${esc(money(e.price))} · <span class="paybadge ${e.payment}">${e.payment === 'qris' ? 'QRIS' : 'Cash'}</span></div></div>
          <div class="esub">${esc(money(e.subtotal))}</div>`;
        list.appendChild(row);
      });
      const sum = document.createElement('div');
      sum.className = 'trow grand';
      sum.innerHTML = `<span>Total</span><b>${esc(money(total))}</b>`;
      list.appendChild(sum);
    };
    renderItems();
    head.addEventListener('click', () => list.classList.toggle('hidden'));
    body.appendChild(head);
    body.appendChild(list);
  });
  const foot = $('modalFoot');
  foot.classList.remove('hidden');
  foot.innerHTML = '<button class="btn ghost" id="modalClose2">Tutup</button>';
  $('modalClose2').addEventListener('click', closeModal);
}

function drawBars(cv, vals, labels, counts, monthTotal) {
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 320, H = 150;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  const nums = vals.map(v => Number(v) || 0);
  const max = Math.max(...nums, 0);
  const maxC = Math.max(...(counts || []), 0);
  const n = nums.length, bw = (W - 16) / n;
  const plotH = H - 46;
  const pts = [];
  nums.forEach((v, i) => {
    // Zero sales draws no bar (just a baseline tick) instead of a 4px fake bar.
    const h = v > 0 ? Math.max(4, (v / max) * plotH) : 0;
    const x = 8 + i * bw + bw * 0.2, w = bw * 0.6, y = H - 22 - h;
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, '#34d399'); g.addColorStop(1, '#0ea5e9');
    ctx.fillStyle = i === n - 1 ? g : '#24314f';
    if (h > 0) {
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, 5); ctx.fill(); }
      else ctx.fillRect(x, y, w, h);
    } else {
      ctx.strokeStyle = '#3b4460'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, H - 22); ctx.lineTo(x + w, H - 22); ctx.stroke();
    }
    ctx.fillStyle = '#8b96b3'; ctx.font = '10px Inter,system-ui'; ctx.textAlign = 'center';
    ctx.fillText(labels[i], x + w / 2, H - 8);
    // sales count dot position (scaled to same plot height)
    const c = (counts && counts[i]) || 0;
    const cy = H - 22 - (c > 0 && maxC > 0 ? (c / maxC) * plotH : 0);
    pts.push([x + w / 2, cy, c, v]);
  });
  if (counts) {
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach(([x, y], i) => { i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    pts.forEach(([x, y, c]) => {
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fde68a'; ctx.font = 'bold 9px Inter,system-ui'; ctx.textAlign = 'center';
      ctx.fillText(String(c), x, y - 7);
    });
  }
  if (typeof monthTotal === 'function') {
    ctx.fillStyle = '#64708c'; ctx.font = '10px Inter,system-ui'; ctx.textAlign = 'right';
    ctx.fillText('bulan: ' + money(monthTotal()), W - 6, 12);
  }
}

/* ---------- history ---------- */
function openDay(date) {
  viewDate = date;
  $('viewDate').value = date;
  safe(renderSell);
  const t = document.querySelector('.bottomnav .tab[data-tab="sell"]');
  if (t) t.click();
  else { document.querySelectorAll('.tabpage').forEach(s => s.classList.add('hidden')); $('tab-sell').classList.remove('hidden'); }
  window.scrollTo({ top: 0 });
}
function loadHistory() {
  if (!$('histMonth')) return;
  const m = $('histMonth').value || todayStr().slice(0, 7);
  const inMonth = loadEntries().filter(e => !e.deleted && e.date.slice(0, 7) === m);
  const byDay = {};
  inMonth.forEach(e => { (byDay[e.date] = byDay[e.date] || []).push(e); });
  const days = Object.keys(byDay).sort().reverse().map(d => ({ date: d, ...summarize(byDay[d]) }));
  const mt = summarize(inMonth);
  $('histTotal').textContent = money(mt.total);
  $('histCount').textContent = days.length + ' hari · ' + mt.count + ' trx';
  $('histAvg').textContent = money(days.length ? mt.total / days.length : 0);
  const tb = $('histTable').querySelector('tbody'); tb.innerHTML = '';
  if (!days.length) { tb.innerHTML = '<tr><td colspan="3" class="muted center">Belum ada penjualan.</td></tr>'; return; }
  days.forEach(d => {
    const tr = document.createElement('tr');
    tr.className = 'day-row';
    tr.innerHTML = `<td><b>${esc(d.date)}</b></td><td>${d.count}</td><td><b>${esc(money(d.total))}</b> <span class="link">›</span></td>`;
    tr.addEventListener('click', () => openDay(d.date));
    tb.appendChild(tr);
  });
}

/* ---------- backup ---------- */
/* ---------- share per-shift report (WA text + Excel CSV) ---------- */
function shiftEntries(date, shift) {
  const sh = normShift(shift ?? viewShift);
  const byId = {};
  loadNotes().forEach(n => { byId[n.id] = n; });
  return loadEntries()
    .filter(e => !e.deleted && e.date === date)
    .filter(e => normShift(byId[e.note_id] ? byId[e.note_id].shift : 'pagi') === sh)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}
/* 7-day chart on Penjualan; tapping a bar opens that day's receipts.
   Bars are real DOM buttons overlaid on the canvas so taps hit reliably. */
function renderSellChart() {
  const cv = $('sellChart');
  if (!cv || typeof cv.getContext !== 'function') return;
  const wrap = cv.parentElement;
  let layer = $('chartBars');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'chartBars';
    layer.className = 'chart-bars';
    cv.parentNode.insertBefore(layer, cv.nextSibling);
  }
  layer.innerHTML = '';
  const all = loadEntries().filter(e => !e.deleted);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = localDay(d);
    const dayList = all.filter(e => e.date === ds);
    days.push({
      date: ds,
      label: ds.slice(5).replace('-', '/'),
      total: dayList.reduce((a, e) => a + (Number(e.subtotal) || 0), 0),
      isToday: ds === todayStr()
    });
  }
  drawSalesChart(cv, days);
  // One overlay button per day, positioned under its bar.
  const max = Math.max(...days.map(d => d.total), 0);
  days.forEach(d => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chart-bar-hit' + (d.isToday ? ' today' : '');
    b.dataset.date = d.date;
    b.title = d.date + ' · ' + money(d.total);
    b.setAttribute('aria-label', 'Detail penjualan ' + d.date);
    if (d.total > 0) b.style.height = Math.max(8, (d.total / max) * 100) + '%';
    b.addEventListener('click', () => openDayPopup(d.date));
    layer.appendChild(b);
  });
  const legend = $('chartLegend');
  if (legend) {
    const withSales = days.filter(d => d.total > 0).length;
    legend.textContent = `${withSales}/7 hari ada penjualan · ketuk batang untuk detail`;
  }
}

function buildShiftReport(date, shift) {
  const sh = normShift(shift ?? viewShift);
  const list = shiftEntries(date, sh);
  const s = summarize(list);
  // Fee on closed QRIS receipts is not in any entry's subtotal, so sum it from
  // the note snapshots; open receipts have no fee yet until they're closed.
  const states = loadStates();
  let feeTotal = 0;
  loadNotes().filter(n => !n.deleted && n.date === date && normShift(n.shift) === sh)
    .forEach(n => { const st = states[n.id]; if (st && st.closed && st.fee) feeTotal += Number(st.fee) || 0; });
  feeTotal = Math.round(feeTotal * 100) / 100;
  const withFee = { ...s, total: Math.round((s.total + feeTotal) * 100) / 100 };
  const shop = settings.shop_name || 'My Sales Notes';
  let dateId = date;
  try {
    const [y, m, d] = date.split('-').map(Number);
    dateId = new Date(y, m - 1, d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  } catch (e) {}
  const bar = '━━━━━━━━━━━━━━━';
  const avg = s.count ? Math.round(s.total / s.count) : 0;
  const lines = [];
  lines.push('*LAPORAN PENJUALAN — ' + shop.toUpperCase() + '*');
  lines.push(bar);
  lines.push('Tanggal : ' + dateId);
  lines.push('Shift   : ' + shiftLabel(sh));
  lines.push(bar);
  lines.push('*Total Pendapatan : ' + money(withFee.total) + '*');
  if (feeTotal) lines.push('Biaya QRIS 0.7% : ' + money(feeTotal));
  lines.push('Total Transaksi  : ' + s.count + ' transaksi');
  lines.push('Rata-rata/transaksi : ' + money(s.count ? Math.round(withFee.total / s.count) : 0));
  lines.push('');
  lines.push('Tunai : ' + money(s.cash_total) + ' (' + s.cash_count + ' trx)');
  lines.push('QRIS  : ' + money(s.qris_total) + ' (' + s.qris_count + ' trx)');
  lines.push(bar);
  if (!list.length) lines.push('Belum ada transaksi pada shift ini.');
  else {
    lines.push('*Rincian Transaksi*');
    list.forEach((e, i) => {
      const pay = e.payment === 'qris' ? 'QRIS' : 'Tunai';
      lines.push((i + 1) + '. ' + e.item + ' — ' + e.qty + ' x ' + money(e.price) + ' = *' + money(e.subtotal) + '* (' + pay + ')');
    });
    // Fee is charged on the QRIS receipt total, not on each line, so the
    // detail sum + fee = total. State it explicitly or the numbers won't reconcile.
    if (feeTotal) lines.push('Biaya QRIS 0.7% (total struk QRIS) = *' + money(feeTotal) + '*');
    lines.push('*Total = ' + money(withFee.total) + '*');
  }
  lines.push(bar);
  lines.push('Disusun otomatis oleh ' + shop);
  return { list, summary: s, text: lines.join('\n') };
}
function shiftExcelContent(date, shift) {
  // HTML-table .xls: Excel opens it with title, colored header, borders,
  // and real numbers (Qty/Harga/Subtotal) so SUM() works.
  const sh = normShift(shift ?? viewShift);
  const { list, summary } = buildShiftReport(date, sh);
  const shop = settings.shop_name || 'My Sales Notes';
  let dateId = date;
  try {
    const [y, m, d] = date.split('-').map(Number);
    dateId = new Date(y, m - 1, d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  } catch (e) {}
  const avg = summary.count ? Math.round(summary.total / summary.count) : 0;
  const num = 'mso-number-format:"#,##0";';
  const th = 'background:#1F4E5F;color:#FFFFFF;font-weight:bold;text-align:center;';
  const td = 'border:.5pt solid #B0B0B0;';
  const right = td + 'text-align:right;' + num;
  const center = td + 'text-align:center;';
  let h = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">';
  h += '<head><meta charset="UTF-8"></head><body><table border="1" cellpadding="4" cellspacing="0">';
  h += '<tr><td colspan="6" style="font-size:16pt;font-weight:bold;">LAPORAN PENJUALAN — ' + esc(shop.toUpperCase()) + '</td></tr>';
  h += '<tr><td colspan="6">Tanggal: ' + esc(dateId) + ' &nbsp;|&nbsp; Shift: ' + esc(shiftLabel(sh)) + '</td></tr>';
  h += '<tr><td colspan="6"></td></tr>';
  h += '<tr><td style="' + th + '">No</td><td style="' + th + '">Item</td><td style="' + th + '">Qty</td>'
    + '<td style="' + th + '">Harga (Rp)</td><td style="' + th + '">Subtotal (Rp)</td><td style="' + th + '">Pembayaran</td></tr>';
  list.forEach((e, i) => {
    const pay = e.payment === 'qris' ? 'QRIS' : 'Tunai';
    h += '<tr><td style="' + center + '">' + (i + 1) + '</td>'
      + '<td style="' + td + '">' + esc(e.item) + '</td>'
      + '<td style="' + center + '">' + e.qty + '</td>'
      + '<td style="' + right + '">' + e.price + '</td>'
      + '<td style="' + right + '">' + e.subtotal + '</td>'
      + '<td style="' + center + '">' + pay + '</td></tr>';
  });
  h += '<tr><td colspan="6"></td></tr>';
  const sumRow = (label, val, extra) =>
    '<tr><td colspan="4" style="' + td + 'font-weight:bold;">' + label + '</td>'
    + '<td style="' + right + 'font-weight:bold;">' + val + '</td>'
    + '<td style="' + td + '">' + extra + '</td></tr>';
  h += sumRow('Total Pendapatan', summary.total + feeTotal, summary.count + ' transaksi');
  if (feeTotal) h += sumRow('Biaya QRIS 0.7%', feeTotal, '');
  h += sumRow('Tunai', summary.cash_total, summary.cash_count + ' trx');
  h += sumRow('QRIS', summary.qris_total, summary.qris_count + ' trx');
  h += sumRow('Rata-rata / transaksi', avg, '');
  h += '<tr><td colspan="6">Disusun otomatis oleh ' + esc(shop) + '</td></tr>';
  h += '</table></body></html>';
  return h;
}
function shiftFileName(date, shift, ext) {
  return 'sales-' + date + '-' + normShift(shift ?? viewShift) + '.' + ext;
}
function downloadShiftExcel() {
  const date = viewDate || todayStr();
  const { list } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  const blob = new Blob([shiftExcelContent(date, viewShift)], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = shiftFileName(date, viewShift, 'xls');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Excel shift ' + shiftLabel(viewShift) + ' diunduh ✓', 'ok');
}
async function copyShiftReport() {
  const date = viewDate || todayStr();
  const { list, text } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  try { await navigator.clipboard.writeText(text); toast('Teks laporan disalin ✓', 'ok'); }
  catch (e) { toast('Gagal menyalin', 'err'); }
}
async function postShiftReport(date, shift) {
  // Sends via Worker proxy (bot token stays server-side). Returns true on success.
  if (!SYNC_ON) return false;
  if (!sessionKey || sessionStorage.getItem('sn_unlocked') !== '1') return false;
  if (!navigator.onLine) return false;
  const { text } = buildShiftReport(date, shift);
  try {
    const r = await fetch(SYNC_URL + '/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + sessionKey },
      body: JSON.stringify({ date, shift: normShift(shift), text }),
    });
    return r.ok;
  } catch (e) { return false; }
}
async function sendShiftTelegram() {
  const date = viewDate || todayStr();
  const { list } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  if (!SYNC_ON) { toast('Sync mati — Telegram butuh Worker', 'err'); return; }
  if (!sessionKey || sessionStorage.getItem('sn_unlocked') !== '1') { toast('Buka kunci dulu', 'err'); return; }
  toast('Mengirim ke Telegram…', 'info', 1500);
  const ok = await postShiftReport(date, viewShift);
  toast(ok ? 'Terkirim ke Telegram ✓ ' + shiftLabel(viewShift) : 'Gagal kirim — cek koneksi / bot', ok ? 'ok' : 'err');
}
async function shareShiftFile() {
  const date = viewDate || todayStr();
  const { list } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  const file = new File([shiftExcelContent(date, viewShift)], shiftFileName(date, viewShift, 'xls'), { type: 'application/vnd.ms-excel' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Laporan ' + shiftLabel(viewShift) + ' ' + date }); return; }
    catch (e) { if (String(e && e.name) === 'AbortError') return; }
  }
  // Fallback: download the Excel file.
  downloadShiftExcel();
}
function exportDB() {
  const blob = new Blob([JSON.stringify({ entries: loadEntries(), notes: loadNotes(), states: loadStates(), products: loadProducts(), settings, exported_at: nowIso() }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'sales-notes-' + todayStr() + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Backup diunduh', 'ok');
}
async function importDB() {
  const f = $('importFile').files[0];
  if (!f) { toast('Pilih file JSON dulu', 'err'); return; }
  let j;
  try { j = JSON.parse(await f.text()); } catch (e) { toast('JSON tidak valid', 'err'); return; }
  const incoming = j.entries || j.sales;
  if (!incoming) { toast('File backup salah', 'err'); return; }
  if (!confirm('OK = TIMPA semua data\nCancel = TAMBAH di atas')) return;
  const stamp = nowIso();
  const list = [];
  (Array.isArray(incoming) ? incoming : []).forEach(e => {
    const date = String(e.date || '').trim();
    const item = String(e.item || e.name || '').trim();
    const qty = Number(e.qty ?? 1), price = Number(e.price ?? 0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !item || !(qty > 0) || !(price >= 0)) return;
    const payment = String(e.payment || 'cash').toLowerCase() === 'qris' ? 'qris' : 'cash';
    list.push({ id: String(e.id || uid()), note_id: String(e.note_id || ''), date, item, qty, price, subtotal: Math.round(qty * price * 100) / 100, payment, note: '', created_at: e.created_at || stamp, updated_at: stamp, deleted: 0 });
  });
  saveEntries(list);
  if (j.settings && (j.settings.shop_name || j.settings.currency)) {
    if (j.settings.shop_name) settings.shop_name = String(j.settings.shop_name).slice(0, 60);
    if (j.settings.currency) settings.currency = String(j.settings.currency).slice(0, 10);
    localStorage.setItem(LS_S, JSON.stringify(settings));
    localStorage.setItem(LS_SU, nowIso());
    try { localStorage.setItem(LS_DSET, '1'); } catch (e) {}
  }
  if (Array.isArray(j.notes)) {
    const nn = j.notes.map(n => ({ ...n, shift: normShift(n.shift || 'pagi') }));
    saveNotes(nn);
  }
  if (j.states) localStorage.setItem(LS_ST, JSON.stringify(j.states));
  if (Array.isArray(j.products)) { saveProducts(j.products); localStorage.setItem(LS_DP, JSON.stringify(j.products.map(p => p.id))); }
  localStorage.removeItem(LS_MG); migrate();
  $('importFile').value = '';
  renderAll(); syncSoon(); toast('Import ' + list.length + ' sales ✓', 'ok');
}

/* ---------- cloud sync (offline-first, +products) ---------- */
let syncing = false, syncTimer = null;
const LS_OK = 'sn_last_ok';
function pendingCount() {
  try {
    return (JSON.parse(localStorage.getItem(LS_D) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DN) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DS) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DP) || '[]').length)
      + (localStorage.getItem(LS_DSET) === '1' ? 1 : 0);
  } catch (e) { return 0; }
}
function lastOkLabel() {
  const t = localStorage.getItem(LS_OK);
  if (!t) return 'belum pernah';
  try {
    const d = new Date(t);
    return d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return t; }
}
function setSyncState(s) {
  const el = $('syncDot');
  if (!el) return;
  const map = { ok: ['✓ synced', '#34d399'], sync: ['… syncing', '#fbbf24'], offline: ['✕ offline', '#f87171'], off: ['– sync off', '#8b96b3'], key: ['! kunci salah', '#f87171'] };
  const [t, c] = map[s] || map.off;
  el.textContent = t; el.style.color = c;
  el.title = s === 'ok' ? ('terakhir sinkron ' + lastOkLabel())
    : s === 'offline' ? ('offline — tersimpan di HP ini, terkirim nanti · ' + pendingCount() + ' menunggu · terakhir ok ' + lastOkLabel())
    : t;
}
async function syncNow() {
  if (!SYNC_ON) { setSyncState('off'); return; }
  if (!sessionKey || sessionStorage.getItem('sn_unlocked') !== '1') return;
  if (syncing || !navigator.onLine) { if (!navigator.onLine) setSyncState('offline'); return; }
  syncing = true; setSyncState('sync');
  try {
    const dirtyIds = JSON.parse(localStorage.getItem(LS_D) || '[]');
    const dirtyNotes = JSON.parse(localStorage.getItem(LS_DN) || '[]');
    const dirtyStates = JSON.parse(localStorage.getItem(LS_DS) || '[]');
    const dirtyProds = JSON.parse(localStorage.getItem(LS_DP) || '[]');
    const dirtySettings = localStorage.getItem(LS_DSET) === '1';
    if (dirtyIds.length || dirtyNotes.length || dirtyStates.length || dirtyProds.length || dirtySettings) {
      const changes = loadEntries().filter(e => dirtyIds.includes(e.id)).slice(0, 500);
      const noteChanges = loadNotes().filter(x => dirtyNotes.includes(x.id)).slice(0, 200);
      const states = loadStates();
      const stateChanges = dirtyStates.filter(d => states[d]).map(d => ({ id: d, ...states[d] })).slice(0, 200);
      const prodChanges = loadProducts().filter(p => dirtyProds.includes(p.id)).slice(0, 200);
      const settingsPayload = dirtySettings
        ? { value: JSON.stringify({ shop_name: settings.shop_name, currency: settings.currency }), updated_at: localStorage.getItem(LS_SU) || nowIso() }
        : undefined;
      const r = await fetch(SYNC_URL + '/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + sessionKey },
        body: JSON.stringify({ changes, notes: noteChanges, states: stateChanges, products: prodChanges, settings: settingsPayload }),
      });
      if (r.status === 401) { setSyncState('key'); syncing = false; return; }
      if (!r.ok) throw new Error('push ' + r.status);
      localStorage.setItem(LS_D, JSON.stringify(dirtyIds.filter(id => !changes.some(e => e.id === id))));
      localStorage.setItem(LS_DN, JSON.stringify(dirtyNotes.filter(id => !noteChanges.some(x => x.id === id))));
      localStorage.setItem(LS_DS, JSON.stringify(dirtyStates.filter(d => !stateChanges.some(s => s.id === d))));
      localStorage.setItem(LS_DP, JSON.stringify(dirtyProds.filter(id => !prodChanges.some(p => p.id === id))));
      if (dirtySettings) localStorage.setItem(LS_DSET, '0');
    }
    const since = localStorage.getItem(LS_LP) || '1970-01-01T00:00:00';
    const r2 = await fetch(SYNC_URL + '/api/pull?since=' + encodeURIComponent(since), { headers: { 'Authorization': 'Bearer ' + sessionKey } });
    if (r2.status === 401) { setSyncState('key'); syncing = false; return; }
    if (!r2.ok) throw new Error('pull ' + r2.status);
    const { entries: remote, notes: remoteNotes, states: remoteStates, products: remoteProds, settings: remoteSettings } = await r2.json();
    let newest = since;
    const bump = u => { if (u > newest) newest = u; };
    if (remote && remote.length) {
      const map = {};
      loadEntries().forEach(e => { map[e.id] = e; });
      remote.forEach(re => {
        const cur = map[re.id];
        if (!cur) map[re.id] = re;
        else if ((re.updated_at || '') > (cur.updated_at || '')) map[re.id] = (cur.note_id && !re.note_id) ? cur : re;
        bump(re.updated_at);
      });
      saveEntries(Object.values(map));
    }
    if (remoteNotes && remoteNotes.length) {
      const map = {};
      loadNotes().forEach(x => { map[x.id] = x; });
      remoteNotes.forEach(rn => {
        if (!rn.shift) rn.shift = 'pagi';
        rn.shift = normShift(rn.shift);
        const cur = map[rn.id]; if (!cur || (rn.updated_at || '') > (cur.updated_at || '')) map[rn.id] = rn; bump(rn.updated_at); });
      saveNotes(Object.values(map));
    }
    if (remoteStates && remoteStates.length) {
      const states = loadStates();
      remoteStates.forEach(rs => { const cur = states[rs.id]; if (!cur || (rs.updated_at || '') > (cur.updated_at || '')) states[rs.id] = rs; bump(rs.updated_at); });
      localStorage.setItem(LS_ST, JSON.stringify(states));
    }
    if (remoteProds && remoteProds.length) {
      const map = {};
      loadProducts().forEach(p => { map[p.id] = p; });
      remoteProds.forEach(rp => { const cur = map[rp.id]; if (!cur || (rp.updated_at || '') > (cur.updated_at || '')) map[rp.id] = rp; bump(rp.updated_at); });
      saveProducts(Object.values(map));
    }
    if (remoteSettings && remoteSettings.length) {
      // Shop settings: newest updated_at wins (last writer wins across devices).
      const localTs = localStorage.getItem(LS_SU) || '';
      remoteSettings.forEach(rs => {
        bump(rs.updated_at);
        if ((rs.updated_at || '') > localTs) {
          try {
            const v = JSON.parse(rs.value || '{}');
            if (v.shop_name) settings.shop_name = String(v.shop_name).slice(0, 60);
            if (v.currency) settings.currency = String(v.currency).slice(0, 10);
            localStorage.setItem(LS_S, JSON.stringify(settings));
            localStorage.setItem(LS_SU, rs.updated_at);
            localStorage.setItem(LS_DSET, '0');
            refreshTitles();
          } catch (e) {}
        }
      });
    }
    localStorage.setItem(LS_LP, ((remote && remote.length) || (remoteNotes && remoteNotes.length) || (remoteStates && remoteStates.length) || (remoteProds && remoteProds.length) || (remoteSettings && remoteSettings.length)) ? newest : nowIso());
    try { seedProductsFromEntries(); } catch (e) {}
    renderAll();
    localStorage.setItem(LS_OK, nowIso());
    setSyncState('ok');
  } catch (e) {
    setSyncState('offline');
    // transient mobile drop? retry once in 10s instead of waiting for the 30s timer
    clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 10000);
  }
  syncing = false;
}
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 1500); }

/* ---------- bind ---------- */
$('btnSetup').addEventListener('click', doSetup);
$('loginKey').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
$('setupKey2').addEventListener('keydown', e => { if (e.key === 'Enter') doSetup(); });
$('btnLogin').addEventListener('click', doLogin);
$('btnLogout').addEventListener('click', doLogout);
$('btnPrevDay').addEventListener('click', () => { const [y, m, d] = viewDate.split('-').map(Number); viewDate = localDay(new Date(y, m - 1, d - 1)); $('viewDate').value = viewDate; renderSell(); });
$('btnNextDay').addEventListener('click', () => { const [y, m, d] = viewDate.split('-').map(Number); viewDate = localDay(new Date(y, m - 1, d + 1)); $('viewDate').value = viewDate; renderSell(); });
$('btnToday').addEventListener('click', () => { viewDate = todayStr(); $('viewDate').value = viewDate; renderSell(); });
$('viewDate').addEventListener('change', e => { if (e.target.value) { viewDate = e.target.value; renderSell(); } });
// Payment is chosen per receipt, not per item: switching the toggle only
// re-tags the cart, it never discards what the user already typed. (Clearing
// here used to wipe entered items - that was the bug.)
$('payCash').addEventListener('click', () => setPay('cash'));
$('payQris').addEventListener('click', () => setPay('qris'));
if ($('authShiftPagi')) $('authShiftPagi').addEventListener('click', () => setAuthShift('pagi'));
if ($('authShiftSiang')) $('authShiftSiang').addEventListener('click', () => setAuthShift('siang'));
if ($('authShiftLembur')) $('authShiftLembur').addEventListener('click', () => setAuthShift('lembur'));
$('btnCheckout').addEventListener('click', checkout);
if ($('btnAddItem')) $('btnAddItem').addEventListener('click', openAddItemModal);
$('btnClearCart').addEventListener('click', () => { cart.length = 0; renderCart(); });
$('receiptDetailToggle').addEventListener('click', () => setDetailOpen(!detailOpen()));
$('receiptDetailToggle').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetailOpen(!detailOpen()); }
});
if ($('cartItemName')) {
  $('cartItemName').addEventListener('input', e => {
    const p = findProductByName(e.target.value);
    if (!p) return;
    if (!$('cartItemQty').value || Number($('cartItemQty').value) === 1) $('cartItemQty').value = 1;
    $('cartItemPrice').value = p.price;
  });
  $('cartItemName').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); $('btnCartAdd').click(); }
  });
}
$('btnCartAdd').addEventListener('click', () => {
  addToCart($('cartItemName').value, $('cartItemQty').value, $('cartItemPrice').value);
  $('cartItemName').value = ''; $('cartItemQty').value = 1; $('cartItemPrice').value = '';
  $('cartItemName').focus();
});
$('cartItemQty').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnCartAdd').click(); });
$('cartItemPrice').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnCartAdd').click(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target && e.target.id === 'cartItemName') { e.preventDefault(); $('btnCartAdd').click(); }
});
$('btnSaveProduct').addEventListener('click', saveProduct);
$('btnCancelProduct').addEventListener('click', cancelProductForm);
$('statMonth').addEventListener('change', renderStats);
$('btnLoadHist').addEventListener('click', loadHistory);
$('btnSaveSettings').addEventListener('click', saveSettings);
$('btnChangeKey').addEventListener('click', changeKey);
$('btnExport').addEventListener('click', exportDB);
$('btnImport').addEventListener('click', importDB);
if ($('btnManageQuick')) $('btnManageQuick').addEventListener('click', () => {
  const tabs = document.querySelectorAll('.bottomnav .tab');
  tabs.forEach(t => { if (t.dataset.tab === 'products') t.click(); });
});
if ($('quickSellSearch')) {
  $('quickSellSearch').addEventListener('input', e => {
    quickSellQuery = e.target.value || '';
    renderQuickSell();
  });
}
if ($('btnBulkMode')) $('btnBulkMode').addEventListener('click', () => setBulkMode());
if ($('btnBulkCancel')) $('btnBulkCancel').addEventListener('click', () => setBulkMode(false));
if ($('btnBulkDelete')) $('btnBulkDelete').addEventListener('click', bulkDelete);
if ($('bulkAll')) $('bulkAll').addEventListener('change', e => bulkToggleAll(e.target.checked));
if ($('btnDuplicates')) $('btnDuplicates').addEventListener('click', openDuplicates);
if ($('modalClose')) $('modalClose').addEventListener('click', closeModal);
if ($('modal')) $('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
if ($('btnShareTelegram')) $('btnShareTelegram').addEventListener('click', sendShiftTelegram);
if ($('btnShareExcel')) $('btnShareExcel').addEventListener('click', downloadShiftExcel);
if ($('btnShareFile')) $('btnShareFile').addEventListener('click', shareShiftFile);
if ($('btnCopyReport')) $('btnCopyReport').addEventListener('click', copyShiftReport);

/* ---------- init ---------- */
(function init() {
  loadSettings(); migrate();
  viewDate = todayStr();
  viewShift = loadStoredShift();
  authShift = viewShift;
  $('viewDate').value = viewDate;
  $('histMonth').value = todayStr().slice(0, 7);
  $('statMonth').value = todayStr().slice(0, 7);
  setPay('cash'); setAuthShift(authShift);
  if ($('activeShiftLabel')) $('activeShiftLabel').textContent = shiftBadge(viewShift);
  renderCart();
  setSyncState(SYNC_ON ? 'offline' : 'off');
  if (SITE_ENFORCED) { $('keyModeHint').textContent = 'Satu kunci situs (GitHub secret SITE_KEY) untuk semua perangkat.'; $('kOld').closest('.lbl').classList.add('hidden'); $('kNew').closest('.lbl').classList.add('hidden'); $('btnChangeKey').classList.add('hidden'); }
  refreshTitles();
  checkGate();
  if (sessionStorage.getItem('sn_unlocked') === '1') { renderAll(); syncNow(); }
  setInterval(() => { if (sessionStorage.getItem('sn_unlocked') === '1') syncNow(); }, 30000);
  window.addEventListener('online', syncNow);
})();
