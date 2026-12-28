/**
 * quantpulse-bridge.js v2.4 — Adaptasi penuh window.QUANTPULSE_LAST_SIGNAL
 * Kompatibel dengan QuantPulseBridge-v2.3.gs.txt (GAS Web App)
 *
 * Fitur utama:
 *  - Membaca sinyal aktif langsung dari window.QUANTPULSE_LAST_SIGNAL (tanpa DOM scrape korup)
 *  - Validasi sanity identik dengan handleQpSendAlert() di server GAS
 *  - Mendukung send_alert, fast_spike, check_now, pin_symbol, unpin_symbol, sync_watchlist, stats
 *  - Menyimpan Web App URL & Bridge Key di localStorage (aman untuk GitHub Pages publik)
 */
(function () {
  'use strict';

  const LS_URL = 'QP_BRIDGE_GAS_URL';
  const LS_KEY = 'QP_BRIDGE_SECRET_KEY';
  const LS_AUTOPIN = 'QP_BRIDGE_AUTOPIN';
  const STALE_MS = 5 * 60 * 1000; // Peringatan bila sinyal > 5 menit

  const state = {
    url: (localStorage.getItem(LS_URL) || '').trim(),
    key: (localStorage.getItem(LS_KEY) || '').trim(),
    autoPin: localStorage.getItem(LS_AUTOPIN) !== '0'
  };

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function toNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (v === null || v === undefined || v === '') return NaN;
    const cleaned = String(v).replace(/,/g, '').replace(/[^0-9.\-]/g, '');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }

  function normalizeSymbol(raw) {
    const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!s) return '';
    if (s === 'XAUUSD' || s === 'GOLD' || s === 'XAU') return 'XAUUSD';
    if (s.endsWith('USDT') && s.length >= 6 && s.length <= 16) return s;
    if (/^[A-Z0-9]{2,10}$/.test(s)) return s + 'USDT';
    return '';
  }

  function normalizeTf(raw) {
    const t = String(raw || '15m').trim();
    const map = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '1H': '1H', '60m': '1H' };
    return map[t] || '15m';
  }

  function isConfigured() {
    return Boolean(state.url && state.key);
  }

  // Toast notifikasi ringan tanpa bergantung pada UI index.html
  function toast(msg, isErr) {
    let box = document.getElementById('qpBridgeToast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'qpBridgeToast';
      box.style.cssText = [
        'position:fixed', 'right:16px', 'bottom:16px', 'z-index:99999',
        'max-width:340px', 'padding:10px 14px', 'border-radius:10px',
        'font:12.5px/1.4 Inter,system-ui,sans-serif', 'color:#e6f0ff',
        'box-shadow:0 8px 28px rgba(0,0,0,.45)', 'transition:opacity .2s'
      ].join(';');
      document.body.appendChild(box);
    }
    box.style.background = isErr ? '#3b0e1a' : '#0b2928';
    box.style.border = isErr ? '1px solid #f43f5e' : '1px solid #00e5c3';
    box.textContent = msg;
    box.style.opacity = '1';
    clearTimeout(box._tid);
    box._tid = setTimeout(() => { box.style.opacity = '0'; }, 4200);
  }

  /**
   * Normalisasi object dari window.QUANTPULSE_LAST_SIGNAL.
   * Mendukung variasi key camelCase, snake_case, maupun nested levels.{entry,sl,tp1,tp2,tp3}.
   */
  function readNormalizedSignal() {
    const raw = window.QUANTPULSE_LAST_SIGNAL;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'window.QUANTPULSE_LAST_SIGNAL belum tersedia. Tunggu data chart selesai dimuat.' };
    }

    const lv = (raw.levels && typeof raw.levels === 'object') ? raw.levels : raw;
    const symbol = normalizeSymbol(raw.symbol || raw.sym || raw.pair);
    if (!symbol) return { ok: false, error: 'Field symbol pada window.QUANTPULSE_LAST_SIGNAL kosong/tidak valid.' };

    const tf = normalizeTf(raw.tf || raw.timeframe);
    const rawDir = String(raw.direction || raw.dir || raw.signal || raw.planDir || '').toUpperCase();
    const isWait = !rawDir || rawDir.includes('WAIT') || rawDir.includes('NO SETUP') || rawDir.includes('NEUTRAL');
    const direction = rawDir.includes('SELL') || rawDir.includes('SHORT')
      ? 'SELL'
      : (rawDir.includes('BUY') || rawDir.includes('LONG') ? 'BUY' : 'WAIT');

    const rawExec = String(raw.execType || raw.exec_type || raw.orderType || '').toUpperCase();
    const execType = rawExec.includes('NOW') || rawExec.includes('MARKET') ? 'NOW' : 'LIMIT';

    const entry = toNum(lv.entry ?? raw.entry ?? raw.entryPrice);
    const sl = toNum(lv.sl ?? raw.sl ?? raw.stopLoss);
    const tp1 = toNum(lv.tp1 ?? raw.tp1);
    const tp2 = toNum(lv.tp2 ?? raw.tp2);
    const tp3 = toNum(lv.tp3 ?? raw.tp3);
    const livePrice = toNum(raw.livePrice ?? raw.price ?? raw.signal_price ?? raw.currentPrice);
    const tsMs = toNum(raw.timestampMs ?? raw.updatedAt ?? raw.ts ?? 0);
    const isStale = tsMs > 0 && (Date.now() - tsMs > STALE_MS);

    const source = String(raw.source || raw.feedSource || raw.feed_source || (symbol === 'XAUUSD' ? 'Yahoo GC=F (QuantPulse)' : 'Bybit Perp'));
    const mtfConsensus = String(raw.mtfConsensus || raw.mtf_consensus || raw.mtf || '');
    const oiFlow = String(raw.oiFlow || raw.oi_flow || raw.flowLabel || (raw.flow && raw.flow.label) || '');

    return {
      ok: true,
      isWait,
      isStale,
      timestampMs: tsMs,
      data: {
        symbol,
        tf,
        direction,
        execType,
        entry,
        sl,
        tp1,
        tp2: Number.isFinite(tp2) && tp2 > 0 ? tp2 : 0,
        tp3: Number.isFinite(tp3) && tp3 > 0 ? tp3 : 0,
        livePrice: Number.isFinite(livePrice) && livePrice > 0 ? livePrice : 0,
        source,
        mtfConsensus,
        oiFlow
      }
    };
  }

  /**
   * Validasi ketat sebelum dikirim — identik dengan handleQpSendAlert() di QuantPulseBridge-v2.3.gs.txt
   */
  function validatePlan(d) {
    if (d.direction !== 'BUY' && d.direction !== 'SELL') {
      return { valid: false, reason: 'Status masih WAIT / NO SETUP.' };
    }
    if (!Number.isFinite(d.entry) || !Number.isFinite(d.sl) || !Number.isFinite(d.tp1) || d.entry <= 0 || d.sl <= 0 || d.tp1 <= 0) {
      return { valid: false, reason: 'Entry / SL / TP1 belum lengkap atau bukan angka valid.' };
    }
    if (d.direction === 'BUY' && !(d.sl < d.entry && d.tp1 > d.entry)) {
      return { valid: false, reason: 'Urutan harga BUY salah (wajib SL < Entry < TP1).' };
    }
    if (d.direction === 'SELL' && !(d.sl > d.entry && d.tp1 < d.entry)) {
      return { valid: false, reason: 'Urutan harga SELL salah (wajib TP1 < Entry < SL).' };
    }
    if (d.symbol === 'XAUUSD' && (d.entry < 1000 || d.entry > 20000)) {
      return { valid: false, reason: `Harga XAUUSD di luar rentang wajar (${d.entry}).` };
    }
    const risk = Math.abs(d.entry - d.sl);
    const slPct = (risk / d.entry) * 100;
    const rr1 = Math.abs(d.tp1 - d.entry) / risk;
    if (slPct < 0.08 || slPct > 15) {
      return { valid: false, reason: `Jarak SL (${slPct.toFixed(2)}%) di luar rentang 0.08%–15%.` };
    }
    if (rr1 < 0.3 || rr1 > 10) {
      return { valid: false, reason: `RR1 (${rr1.toFixed(2)}) di luar rentang 0.3–10.` };
    }
    return { valid: true, slPct, rr1 };
  }

  async function gasGet(params) {
    if (!state.url) throw new Error('Web App URL GAS belum diisi.');
    const u = new URL(state.url);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    });
    const res = await fetch(u.toString(), { method: 'GET', redirect: 'follow' });
    const txt = await res.text();
    try { return JSON.parse(txt); } catch { return { ok: false, error: 'Respons GAS bukan JSON: ' + txt.slice(0, 120) }; }
  }

  async function gasPost(payload) {
    if (!isConfigured()) {
      openModal();
      throw new Error('Isi Web App URL & Bridge Key terlebih dulu di Bot Sync.');
    }
    // text/plain menghindari preflight OPTIONS CORS di Google Apps Script
    const res = await fetch(state.url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({}, payload, { key: state.key }))
    });
    const txt = await res.text();
    try { return JSON.parse(txt); } catch { return { ok: false, error: 'Respons GAS bukan JSON: ' + txt.slice(0, 120) }; }
  }

  async function ping() {
    const r = await gasGet({ action: 'ping' });
    if (r.ok) toast(`GAS aktif (${r.serverTimeWib || 'OK'})`);
    else toast(r.error || 'Ping gagal', true);
    return r;
  }

  async function fetchWatchlist() {
    return gasGet({ action: 'watchlist', key: state.key });
  }

  async function fetchStats() {
    return gasGet({ action: 'stats', key: state.key });
  }

  async function pinSymbol(symbol, permanent) {
    const sym = normalizeSymbol(symbol);
    if (!sym) throw new Error('Symbol tidak valid.');
    const r = await gasPost({ action: 'pin_symbol', symbol: sym, permanent: Boolean(permanent) });
    if (r.ok) toast(`Pinned ${sym} ke watchlist 24/7.`);
    else toast(r.error || 'Gagal pin symbol', true);
    return r;
  }

  async function unpinSymbol(symbol) {
    const sym = normalizeSymbol(symbol);
    const r = await gasPost({ action: 'unpin_symbol', symbol: sym });
    if (r.ok) toast(`Unpinned ${sym}.`);
    else toast(r.error || 'Gagal unpin symbol', true);
    return r;
  }

  async function syncWatchlist(symbols) {
    return gasPost({ action: 'sync_watchlist', symbols: Array.isArray(symbols) ? symbols : [] });
  }

  async function checkNow(symbol, tf, sendTelegram) {
    const parsed = readNormalizedSignal();
    const sym = normalizeSymbol(symbol || (parsed.ok ? parsed.data.symbol : ''));
    const useTf = normalizeTf(tf || (parsed.ok ? parsed.data.tf : '15m'));
    if (!sym) {
      toast('Symbol belum tersedia untuk dicek.', true);
      return { ok: false, error: 'Symbol kosong.' };
    }
    const r = await gasPost({ action: 'check_now', symbol: sym, tf: useTf, sendTelegram: Boolean(sendTelegram) });
    if (r.ok) toast(sendTelegram ? `Snapshot ${sym} (${useTf}) terkirim ke Telegram.` : `Snapshot ${sym} (${useTf}) diterima.`);
    else toast(r.error || 'Cek server gagal', true);
    return r;
  }

  async function sendFastSpike(opts) {
    const p = Object.assign({ autoPin: state.autoPin }, opts || {});
    return gasPost(Object.assign({ action: 'fast_spike' }, p));
  }

  /**
   * Kirim sinyal aktif dari window.QUANTPULSE_LAST_SIGNAL ke endpoint send_alert GAS.
   */
  async function sendAlert(options) {
    const opts = options || {};
    if (!isConfigured()) {
      openModal();
      return { ok: false, error: 'Konfigurasi Bot Sync belum lengkap.' };
    }
    const parsed = readNormalizedSignal();
    if (!parsed.ok) {
      toast(parsed.error, true);
      return { ok: false, error: parsed.error };
    }
    const d = parsed.data;
    if (parsed.isWait) {
      if (opts.fallbackCheckNow) return checkNow(d.symbol, d.tf, true);
      const msg = `${d.symbol} (${d.tf}) masih WAIT / NO SETUP — alert ditahan.`;
      toast(msg, true);
      return { ok: false, error: msg };
    }
    if (parsed.isStale && !opts.allowStale) {
      const msg = `Sinyal ${d.symbol} sudah > 5 menit — refresh chart dulu sebelum kirim alert.`;
      toast(msg, true);
      return { ok: false, error: msg };
    }
    const chk = validatePlan(d);
    if (!chk.valid) {
      toast(`Ditolak validator: ${chk.reason}`, true);
      return { ok: false, error: chk.reason };
    }

    const res = await gasPost({
      action: 'send_alert',
      symbol: d.symbol,
      tf: d.tf,
      direction: d.direction,
      execType: d.execType,
      entry: d.entry,
      sl: d.sl,
      tp1: d.tp1,
      tp2: d.tp2,
      tp3: d.tp3,
      livePrice: d.livePrice || d.entry,
      source: d.source,
      mtfConsensus: d.mtfConsensus,
      oiFlow: d.oiFlow
    });

    if (res.ok) toast(`Alert ${d.symbol} ${d.direction} terkirim (${res.signalId || 'OK'}).`);
    else toast(res.error || 'Gagal mengirim alert.', true);
    return res;
  }

  function renderSignalPreview() {
    const el = document.getElementById('qpBridgeSigPreview');
    if (!el) return;
    const parsed = readNormalizedSignal();
    if (!parsed.ok) {
      el.innerHTML = `<span style="color:#f59e0b;">${escHtml(parsed.error)}</span>`;
      return;
    }
    const d = parsed.data;
    const chk = validatePlan(d);
    const badgeCol = chk.valid ? '#10b981' : '#f43f5e';
    const staleTag = parsed.isStale ? ' <span style="color:#f59e0b;">(STALE &gt;5m)</span>' : '';
    el.innerHTML =
      `<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">` +
      `<strong>${escHtml(d.symbol)} • ${escHtml(d.tf)} • ${escHtml(d.direction)} ${escHtml(d.execType)}</strong>` +
      `<span style="color:${badgeCol};font-weight:700;">${chk.valid ? 'VALID' : 'TAHAN'}</span></div>` +
      `<div style="color:#9bb0cc;font-size:11.5px;">Entry: ${Number.isFinite(d.entry) ? d.entry : '--'} | SL: ${Number.isFinite(d.sl) ? d.sl : '--'} | TP1: ${Number.isFinite(d.tp1) ? d.tp1 : '--'}${staleTag}</div>` +
      (!chk.valid ? `<div style="color:#fda4af;font-size:11px;margin-top:3px;">${escHtml(chk.reason)}</div>` : '');
  }

  function ensureModal() {
    if (document.getElementById('qpBridgeModal')) return;
    const wrap = document.createElement('div');
    wrap.id = 'qpBridgeModal';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:99990;display:none;align-items:center;justify-content:center;background:rgba(3,8,18,.78);padding:16px;';
    wrap.innerHTML = `
      <div style="width:100%;max-width:480px;background:#0b1322;border:1px solid #1f4f66;border-radius:14px;padding:18px;color:#e6f0ff;font-family:Inter,system-ui,sans-serif;box-shadow:0 18px 48px rgba(0,0,0,.6);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <div style="font-weight:700;font-size:14.5px;">⚡ QuantPulse Bot Sync (v2.4)</div>
          <button id="qpBrClose" style="background:none;border:none;color:#849bb8;font-size:20px;cursor:pointer;">&times;</button>
        </div>

        <div id="qpBridgeSigPreview" style="background:#0f1a2d;border:1px solid #1b2c47;border-radius:8px;padding:9px 11px;margin-bottom:12px;font-size:12px;"></div>

        <label style="display:block;font-size:11.5px;color:#849bb8;margin-bottom:4px;">GAS Web App URL</label>
        <input id="qpBrUrl" type="url" placeholder="https://script.google.com/macros/s/.../exec"
          style="width:100%;padding:8px 10px;border-radius:8px;border:1px solid #1b2c47;background:#050b14;color:#e6f0ff;font-size:12px;margin-bottom:10px;" />

        <label style="display:block;font-size:11.5px;color:#849bb8;margin-bottom:4px;">Bridge Key (hasil setupBridgeSecret)</label>
        <input id="qpBrKey" type="password" placeholder="Masukkan QP_BRIDGE_SECRET"
          style="width:100%;padding:8px 10px;border-radius:8px;border:1px solid #1b2c47;background:#050b14;color:#e6f0ff;font-size:12px;margin-bottom:10px;" />

        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#cbd5e1;margin-bottom:14px;cursor:pointer;">
          <input id="qpBrAutoPin" type="checkbox" /> Auto-pin koin saat deteksi Fast Spike
        </label>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
          <button id="qpBrSave" style="padding:8px 10px;border-radius:8px;border:none;background:#00e5c3;color:#05201c;font-weight:700;cursor:pointer;font-size:12px;">Simpan &amp; Tes Ping</button>
          <button id="qpBrSendSig" style="padding:8px 10px;border-radius:8px;border:1px solid #10b981;background:#092a22;color:#6ee7b7;font-weight:700;cursor:pointer;font-size:12px;">Kirim Last Signal</button>
          <button id="qpBrCheckNow" style="padding:8px 10px;border-radius:8px;border:1px solid #22d3ee;background:#082633;color:#67e8f9;font-weight:600;cursor:pointer;font-size:12px;">Snapshot GAS → TG</button>
          <button id="qpBrPin" style="padding:8px 10px;border-radius:8px;border:1px solid #f5b942;background:#291f07;color:#fde68a;font-weight:600;cursor:pointer;font-size:12px;">Pin Pair Aktif</button>
        </div>

        <button id="qpBrStatsBtn" style="width:100%;padding:7px 10px;border-radius:8px;border:1px solid #1b2c47;background:#0f1a2d;color:#cbd5e1;cursor:pointer;font-size:12px;">Muat Statistik Win Rate (Tradingku)</button>
        <div id="qpBrStatsOut" style="margin-top:8px;font-size:11.5px;color:#9bb0cc;"></div>
      </div>`;
    document.body.appendChild(wrap);

    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
    document.getElementById('qpBrClose').addEventListener('click', closeModal);

    document.getElementById('qpBrSave').addEventListener('click', async () => {
      state.url = document.getElementById('qpBrUrl').value.trim();
      state.key = document.getElementById('qpBrKey').value.trim();
      state.autoPin = document.getElementById('qpBrAutoPin').checked;
      localStorage.setItem(LS_URL, state.url);
      localStorage.setItem(LS_KEY, state.key);
      localStorage.setItem(LS_AUTOPIN, state.autoPin ? '1' : '0');
      try { await ping(); } catch (err) { toast(err.message, true); }
    });

    document.getElementById('qpBrSendSig').addEventListener('click', () => sendAlert());
    document.getElementById('qpBrCheckNow').addEventListener('click', () => checkNow(null, null, true));
    document.getElementById('qpBrPin').addEventListener('click', async () => {
      const p = readNormalizedSignal();
      if (!p.ok) return toast(p.error, true);
      try { await pinSymbol(p.data.symbol, false); } catch (err) { toast(err.message, true); }
    });

    document.getElementById('qpBrStatsBtn').addEventListener('click', async () => {
      const out = document.getElementById('qpBrStatsOut');
      out.textContent = 'Memuat statistik...';
      try {
        const r = await fetchStats();
        if (!r.ok || !r.stats || r.stats.error) {
          out.innerHTML = `<span style="color:#fda4af;">${escHtml((r.stats && r.stats.error) || r.error || 'Gagal memuat')}</span>`;
          return;
        }
        const s = r.stats;
        out.innerHTML = `Total: <b>${escHtml(s.totalSignals)}</b> | Win: <b>${escHtml(s.wins)}</b> | Loss: <b>${escHtml(s.losses)}</b> | WR: <b>${escHtml(s.winRate)}</b> | Net: <b>${escHtml(s.netPnl)}</b>`;
      } catch (err) {
        out.innerHTML = `<span style="color:#fda4af;">${escHtml(err.message)}</span>`;
      }
    });
  }

  function openModal() {
    ensureModal();
    document.getElementById('qpBrUrl').value = state.url;
    document.getElementById('qpBrKey').value = state.key;
    document.getElementById('qpBrAutoPin').checked = state.autoPin;
    renderSignalPreview();
    document.getElementById('qpBridgeModal').style.display = 'flex';
  }

  function closeModal() {
    const m = document.getElementById('qpBridgeModal');
    if (m) m.style.display = 'none';
  }

  // Kaitkan tombol "Bot Sync" yang sudah ada di header agar tidak menduplikasi tombol
  function bindExistingHeaderButton() {
    const btns = Array.from(document.querySelectorAll('button, a'));
    const existing = btns.find((el) => /bot\s*sync/i.test(el.textContent || ''));
    if (existing && !existing.dataset.qpBrBound) {
      existing.dataset.qpBrBound = '1';
      existing.addEventListener('click', (e) => {
        e.preventDefault();
        openModal();
      });
      return true;
    }
    return false;
  }

  // API publik untuk dipakai langsung dari index.html / console browser
  window.QuantPulseBridge = {
    version: '2.4',
    isConfigured,
    openModal,
    closeModal,
    readNormalizedSignal,
    validatePlan,
    ping,
    fetchWatchlist,
    fetchStats,
    pinSymbol,
    unpinSymbol,
    syncWatchlist,
    checkNow,
    sendFastSpike,
    sendAlert
  };

  function init() {
    ensureModal();
    bindExistingHeaderButton();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
