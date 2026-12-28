@@ -1,950 +1,458 @@
/**
 * quantpulse-bridge.js v2.4 — Integrasi Sinkron QuantPulse Terminal <-> Bot GAS v2.4
 * Pasangan wajib: kode.gs v2.4 + QuantPulseBridge.gs v2.4
 * quantpulse-bridge.js v2.4 — Adaptasi penuh window.QUANTPULSE_LAST_SIGNAL
 * Kompatibel dengan QuantPulseBridge-v2.3.gs.txt (GAS Web App)
 *
 * Fitur & Perbaikan v2.4:
 *  1. Hapus DOM scraping — baca angka numerik langsung dari state.latestData (fix insiden XAUUSD 616.54 / SL 0.56)
 *  2. Normalisasi source XAUUSD ([PROXY PAXGUSDT]) agar evaluateOpenSignals() di kode.gs pakai feed yang sama
 *  3. CORS-safe POST (text/plain;charset=utf-8) + redirect:'follow' + timeout AbortController + deteksi respons non-JSON
 *  4. Deep-link ?symbol=...&tf=... dari tombol Telegram agar langsung membuka pair & timeframe yang sama
 *  5. Validasi pra-kirim (sisi BUY/SELL, SL%, RR1, range XAUUSD, weekend guard XAUUSD) + fallback check_now server
 *  6. Panel Bot Sync: Pin/Unpin 24/7, Sync Watchlist, Cek Sinyal Server (Web vs GAS side-by-side), Stats WinRate, Fast Spike
 * Fitur utama:
 *  - Membaca sinyal aktif langsung dari window.QUANTPULSE_LAST_SIGNAL (tanpa DOM scrape korup)
 *  - Validasi sanity identik dengan handleQpSendAlert() di server GAS
 *  - Mendukung send_alert, fast_spike, check_now, pin_symbol, unpin_symbol, sync_watchlist, stats
 *  - Menyimpan Web App URL & Bridge Key di localStorage (aman untuk GitHub Pages publik)
 */
(function () {
  'use strict';

  const BRIDGE_VERSION = '2.4';
  const LS = {
    URL: 'QP_BRIDGE_URL',
    KEY: 'QP_BRIDGE_KEY',
    PINNED: 'QP_PINNED_LOCAL',
    AUTO_SPIKE: 'QP_FAST_SPIKE_ENABLED',
    SPIKE_PCT_ALT: 'QP_SPIKE_PCT_ALT',
    SPIKE_CDS: 'QP_SPIKE_CDS'
  };

  const CORE_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'];
  const MAJOR_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];
  const VALID_TFS = ['5m', '15m', '30m', '1H'];
  const SPIKE_COOLDOWN_MS = 15 * 60 * 1000;

  let pinnedList = loadJson(LS.PINNED, []);
  let lastRenderSig = '';
  let hasBaselineData = false;
  let toastTimer = null;
  let serverVersion = '';
  let lastCheckSummary = null;

  // ============================================================
  // 1. HELPER UMUM & VALIDASI
  // ============================================================

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }
  const LS_URL = 'QP_BRIDGE_GAS_URL';
  const LS_KEY = 'QP_BRIDGE_SECRET_KEY';
  const LS_AUTOPIN = 'QP_BRIDGE_AUTOPIN';
  const STALE_MS = 5 * 60 * 1000; // Peringatan bila sinyal > 5 menit

  function getConfig() {
    return {
      url: (localStorage.getItem(LS.URL) || '').trim(),
      key: (localStorage.getItem(LS.KEY) || '').trim(),
      autoSpike: localStorage.getItem(LS.AUTO_SPIKE) === '1',
      spikePctAlt: Math.max(0.4, Math.min(20, parseFloat(localStorage.getItem(LS.SPIKE_PCT_ALT) || '1.2') || 1.2))
    };
  }
  const state = {
    url: (localStorage.getItem(LS_URL) || '').trim(),
    key: (localStorage.getItem(LS_KEY) || '').trim(),
    autoPin: localStorage.getItem(LS_AUTOPIN) !== '0'
  };

  function isConfigured() {
    const cfg = getConfig();
    return cfg.url.startsWith('https://script.google.com/') && cfg.key.length >= 8;
  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  function toNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (v === null || v === undefined || v === '') return NaN;
    const cleaned = String(v).replace(/,/g, '').replace(/[^0-9.\-]/g, '');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }

  function normalizeSym(sym) {
    const s = String(sym || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  function normalizeSymbol(raw) {
    const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!s) return '';
    if (s === 'XAUUSD' || s === 'GOLD') return 'XAUUSD';
    if (s === 'XAUUSD' || s === 'GOLD' || s === 'XAU') return 'XAUUSD';
    if (s.endsWith('USDT') && s.length >= 6 && s.length <= 16) return s;
    if (/^[A-Z0-9]{2,10}$/.test(s)) return s + 'USDT';
    return '';
  }

  function normalizeFeedSource(symbol, rawSource) {
    const src = String(rawSource || '').trim();
    if (symbol === 'XAUUSD') {
      if (!src) return 'Yahoo GC=F (QuantPulse)';
      if (/twelvedata|yahoo|gc=f|paxg/i.test(src)) return src;
      // index.html fallback ke PAXGUSDT saat tidak ada TwelveData key
      return src + ' [PROXY PAXGUSDT]';
    }
    return src || 'Bybit Perp';
  }

  function isXauMarketOpenClient(nowMs) {
    const d = new Date(nowMs || Date.now());
    const utcDay = d.getUTCDay();
    const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (utcDay === 6) return false;
    if (utcDay === 5 && utcMin >= 21 * 60 + 45) return false;
    if (utcDay === 0 && utcMin < 23 * 60) return false;
    return true;
  }

  function num(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string') {
      const cleaned = v.replace(/,/g, '').trim();
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
  }

  function fmtP(val, dec) {
    if (!Number.isFinite(val)) return '--';
    const d = Number.isFinite(dec)
      ? dec
      : (typeof getDynamicDecimals === 'function' ? getDynamicDecimals(val) : 2);
    return typeof formatPrice === 'function'
      ? formatPrice(val, d)
      : val.toFixed(d);
  }

  function getAppState() {
    try {
      return typeof state !== 'undefined' ? state : null;
    } catch (e) {
      return null;
    }
  }

  function tfMsOf(tf) {
    return { '5m': 300000, '15m': 900000, '30m': 1800000, '1H': 3600000 }[tf] || 900000;
  }

  function showToast(msg, tone) {
    let el = document.getElementById('qpToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'qpToast';
      el.className = 'fixed bottom-4 right-4 z-[80] max-w-sm px-3.5 py-2.5 rounded-xl border text-xs font-mono shadow-2xl transition-opacity duration-200 pointer-events-none';
      document.body.appendChild(el);
    }
    const styles = {
      ok: 'bg-emerald-950/95 border-emerald-500/50 text-emerald-200',
      warn: 'bg-amber-950/95 border-amber-500/50 text-amber-200',
      err: 'bg-rose-950/95 border-rose-500/50 text-rose-200',
      info: 'bg-slate-900/95 border-cyan-500/50 text-cyan-200'
    };
    el.className = 'fixed bottom-4 right-4 z-[80] max-w-sm px-3.5 py-2.5 rounded-xl border text-xs font-mono shadow-2xl transition-opacity duration-200 ' + (styles[tone] || styles.info);
    el.textContent = msg;
    el.style.opacity = '1';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.opacity = '0'; }, 4200);
  }

  // ============================================================
  // 2. HTTP CLIENT CORS-SAFE KE GOOGLE APPS SCRIPT
  // ============================================================

  async function parseGasResponse(res) {
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error('Respons GAS bukan JSON (cek Deploy Web App: Execute as "Me", Access "Anyone").');
    }
    if (!res.ok) {
      throw new Error(json && json.error ? json.error : ('HTTP ' + res.status));
    }
    return json;
  }

  async function fetchWithAbort(url, options, timeoutMs) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
    try {
      return await fetch(url, Object.assign({}, options, { signal: ctrl.signal, redirect: 'follow' }));
    } finally {
      clearTimeout(t);
    }
  }

  async function gasGet(action, extraParams, skipKeyCheck) {
    const cfg = getConfig();
    if (!cfg.url.startsWith('https://script.google.com/')) {
      throw new Error('Web App URL belum valid (harus diawali https://script.google.com/).');
    }
    if (!skipKeyCheck && cfg.key.length < 8) {
      throw new Error('Bridge Key belum diisi.');
    }
    const qs = new URLSearchParams(Object.assign({ action: action }, skipKeyCheck ? {} : { key: cfg.key }, extraParams || {}));
    const sep = cfg.url.indexOf('?') === -1 ? '?' : '&';
    const res = await fetchWithAbort(cfg.url + sep + qs.toString(), { method: 'GET' }, 15000);
    return parseGasResponse(res);
  }

  async function gasPost(action, body) {
    const cfg = getConfig();
    if (!cfg.url.startsWith('https://script.google.com/')) {
      throw new Error('Web App URL belum valid.');
    }
    if (cfg.key.length < 8) {
      throw new Error('Bridge Key belum diisi.');
    }
    // WAJIB text/plain agar browser tidak mengirim OPTIONS preflight ke GAS
    const res = await fetchWithAbort(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({}, body || {}, { action: action, key: cfg.key }))
    }, 18000);
    return parseGasResponse(res);
  function normalizeTf(raw) {
    const t = String(raw || '15m').trim();
    const map = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H', '1H': '1H', '60m': '1H' };
    return map[t] || '15m';
  }

  // ============================================================
  // 3. BUILDER PAYLOAD NUMERIK MURNI DARI state.latestData
  // ============================================================

  function buildAlertPayloadFromState() {
    const st = getAppState();
    const d = st && st.latestData;
    if (!d || !d.riskManagement) {
      return { ok: false, error: 'Data analisis belum siap. Tunggu chart selesai dimuat.' };
    }

    const sym = normalizeSym(d.symbol);
    const tf = VALID_TFS.includes(d.timeframe) ? d.timeframe : '15m';
    const dir = String(d.signal || '').toUpperCase().indexOf('SELL') !== -1 ? 'SELL' : 'BUY';
    const execType = String(d.executionType || '').toUpperCase().indexOf('LIMIT') !== -1 ? 'LIMIT' : 'NOW';
    const rm = d.riskManagement;

    const entry = num(rm.entry);
    const sl = num(rm.stopLoss);
    const tp1 = num(rm.tp1);
    const tp2 = num(rm.tp2);
    const tp3 = num(rm.tp3);
    const livePrice = num(d.price && (d.price.live || d.price.close));

    const check = validateTradePlan(sym, dir, entry, sl, tp1, tp2, tp3);
    if (!check.ok) {
      return { ok: false, error: check.error, canFallbackServer: true, sym: sym, tf: tf };
    }

    // Cek umur candle agar tidak mengirim sinyal basi
    if (d.candleTimeISO) {
      const cOpenMs = Date.parse(d.candleTimeISO);
      if (Number.isFinite(cOpenMs) && Date.now() - cOpenMs > tfMsOf(tf) * 3 && sym !== 'XAUUSD') {
        return { ok: false, error: 'Data candle web sudah stale (>3 candle). Refresh dulu.', canFallbackServer: true, sym: sym, tf: tf };
      }
    }

    const gw = d.goldenWaveLatest || null;
    const rf = d.rfLatest || null;
    const ob = d.obFinder || null;
    const deriv = d.derivatives || null;
    const mtf = d.mtf || null;
    const prob = d.probability || null;

    const mtfConsensus = mtf
      ? `5m: ${mtf.tf5m.label} | 15m: ${mtf.tf15m.label} | 1H: ${mtf.tf1h.label}`
      : (d.marketBias || '');

    const oiFlow = deriv && deriv.quadrant
      ? `${deriv.quadrant.label} (ΔP ${deriv.priceChangePct >= 0 ? '+' : ''}${Number(deriv.priceChangePct || 0).toFixed(2)}% | OI ${deriv.oiChangePct >= 0 ? '+' : ''}${Number(deriv.oiChangePct || 0).toFixed(2)}%)`
      : '';

    const rfText = rf
      ? `${rf.lastType && rf.lastType !== 'NONE' ? rf.lastType + ' (' + rf.barsAgo + 'b ago)' : (rf.isBull ? 'BULL' : 'BEAR')} @ ${fmtP(num(rf.filt), d.decimals)}`
      : '';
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
      payload: {
        bridgeVersion: BRIDGE_VERSION,
        symbol: sym,
        tf: tf,
        direction: dir,
        execType: execType,
        livePrice: Number.isFinite(livePrice) ? livePrice : entry,
        entry: entry,
        sl: sl,
        tp1: tp1,
        tp2: tp2,
        tp3: tp3,
        source: normalizeFeedSource(sym, d.dataSource),
        setupType: d.setupType || '',
        marketBias: d.marketBias || '',
        probBull: prob ? prob.bullish : null,
        probBear: prob ? prob.bearish : null,
        mtfConsensus: mtfConsensus,
        oiFlow: oiFlow,
        rangeFilter: rfText,
        goldenWave: gw ? { lower: num(gw.lower), upper: num(gw.upper), isBull: Boolean(gw.isBull), isInside: Boolean(gw.isInside) } : null,
        bullOb: ob && ob.latestBull ? { low: num(ob.latestBull.low), high: num(ob.latestBull.high) } : null,
        bearOb: ob && ob.latestBear ? { low: num(ob.latestBear.low), high: num(ob.latestBear.high) } : null,
        rsi: d.indicators ? num(d.indicators.rsi14) : null,
        atr: d.indicators ? num(d.indicators.atr14) : null,
        candleTimeISO: d.candleTimeISO || ''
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

  function validateTradePlan(sym, dir, entry, sl, tp1, tp2, tp3) {
    if (!sym) return { ok: false, error: 'Symbol tidak valid.' };
    if (![entry, sl, tp1, tp2, tp3].every(Number.isFinite) || entry <= 0 || sl <= 0) {
      return { ok: false, error: 'Nilai Entry/SL/TP tidak valid (NaN / ≤0).' };
  /**
   * Validasi ketat sebelum dikirim — identik dengan handleQpSendAlert() di QuantPulseBridge-v2.3.gs.txt
   */
  function validatePlan(d) {
    if (d.direction !== 'BUY' && d.direction !== 'SELL') {
      return { valid: false, reason: 'Status masih WAIT / NO SETUP.' };
    }
    if (sym === 'XAUUSD' && (entry < 1000 || entry > 20000)) {
      return { ok: false, error: `Harga XAUUSD di luar batas wajar (${entry}).` };
    if (!Number.isFinite(d.entry) || !Number.isFinite(d.sl) || !Number.isFinite(d.tp1) || d.entry <= 0 || d.sl <= 0 || d.tp1 <= 0) {
      return { valid: false, reason: 'Entry / SL / TP1 belum lengkap atau bukan angka valid.' };
    }
    if (dir === 'BUY' && !(sl < entry && tp1 > entry && tp2 > tp1 && tp3 > tp2)) {
      return { ok: false, error: 'Urutan level BUY tidak valid (harus SL < Entry < TP1 < TP2 < TP3).' };
    if (d.direction === 'BUY' && !(d.sl < d.entry && d.tp1 > d.entry)) {
      return { valid: false, reason: 'Urutan harga BUY salah (wajib SL < Entry < TP1).' };
    }
    if (dir === 'SELL' && !(sl > entry && tp1 < entry && tp2 < tp1 && tp3 < tp2)) {
      return { ok: false, error: 'Urutan level SELL tidak valid (harus SL > Entry > TP1 > TP2 > TP3).' };
    if (d.direction === 'SELL' && !(d.sl > d.entry && d.tp1 < d.entry)) {
      return { valid: false, reason: 'Urutan harga SELL salah (wajib TP1 < Entry < SL).' };
    }
    const risk = Math.abs(entry - sl);
    const slPct = (risk / entry) * 100;
    const rr1 = Math.abs(tp1 - entry) / risk;
    if (d.symbol === 'XAUUSD' && (d.entry < 1000 || d.entry > 20000)) {
      return { valid: false, reason: `Harga XAUUSD di luar rentang wajar (${d.entry}).` };
    }
    const risk = Math.abs(d.entry - d.sl);
    const slPct = (risk / d.entry) * 100;
    const rr1 = Math.abs(d.tp1 - d.entry) / risk;
    if (slPct < 0.08 || slPct > 15) {
      return { ok: false, error: `Jarak SL tidak wajar (${slPct.toFixed(2)}%, batas 0.08%–15%).` };
      return { valid: false, reason: `Jarak SL (${slPct.toFixed(2)}%) di luar rentang 0.08%–15%.` };
    }
    if (rr1 < 0.3 || rr1 > 10) {
      return { ok: false, error: `RR1 tidak wajar (1:${rr1.toFixed(2)}).` };
      return { valid: false, reason: `RR1 (${rr1.toFixed(2)}) di luar rentang 0.3–10.` };
    }
    return { ok: true, risk: risk, slPct: slPct, rr1: rr1 };
    return { valid: true, slPct, rr1 };
  }

  // ============================================================
  // 4. AKSI BRIDGE (KIRIM ALERT, PIN, CHECK NOW, STATS, SPIKE)
  // ============================================================

  async function sendCurrentAlert(force) {
    if (!isConfigured()) {
      openModal();
      showToast('Isi Web App URL & Bridge Key terlebih dahulu.', 'warn');
      return;
    }

    const built = buildAlertPayloadFromState();
    if (!built.ok) {
      showToast(built.error, 'warn');
      if (built.canFallbackServer) {
        await runServerCheck(built.sym, built.tf, true);
      }
      return;
    }

    const payload = built.payload;
    if (payload.symbol === 'XAUUSD' && !isXauMarketOpenClient(Date.now()) && !force) {
      showToast('Pasar XAUUSD sedang tutup (weekend). Alert diblokir agar tidak hit SL flat tick.', 'warn');
      return;
    }

    const btn = document.getElementById('qpSendAlertBtn');
    const origTxt = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<span>⏳ Kirim...</span>'; }

    try {
      payload.force = Boolean(force);
      const res = await gasPost('send_alert', payload);
      if (res.ok && res.sent) {
        if (res.fallbackUsed) {
          showToast(`Plan web ditolak (${res.rejectedReason}); snapshot server terkirim.`, 'warn');
        } else {
          showToast(`Alert ${payload.symbol} ${payload.direction} (${payload.execType}) terkirim • ${res.signalId || 'OK'}`, 'ok');
        }
      } else if (res.ok && res.skipped) {
        showToast(res.reason || 'Dilewati oleh proteksi anti-duplikat / cooldown.', 'warn');
      } else {
        showToast(res.error || 'Gagal mengirim alert ke Telegram.', 'err');
      }
    } catch (err) {
      showToast('Gagal kirim alert: ' + err.message, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = origTxt; }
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

  async function togglePinCurrentSymbol() {
    const st = getAppState();
    const sym = normalizeSym(st && st.symbol);
    if (!sym) return;
    if (CORE_SYMBOLS.includes(sym)) {
      showToast(`${sym} sudah menjadi Core Symbol (otomatis dipantau GAS 24/7).`, 'info');
      return;
    }
  async function gasPost(payload) {
    if (!isConfigured()) {
      openModal();
      showToast('Setup Bridge Key dulu untuk Pin Watchlist 24/7.', 'warn');
      return;
    }
    const isPinned = pinnedList.some(it => it.symbol === sym);
    try {
      const res = await gasPost(isPinned ? 'unpin_symbol' : 'pin_symbol', { symbol: sym, permanent: false });
      if (res.ok) {
        pinnedList = Array.isArray(res.pinned) ? res.pinned : [];
        saveJson(LS.PINNED, pinnedList);
        updateHeaderPinButton();
        renderPinnedChips();
        showToast(isPinned ? `${sym} di-unpin dari pantauan GAS.` : `${sym} di-pin 72 jam ke bot GAS 24/7.`, 'ok');
      } else {
        showToast(res.error || 'Gagal ubah pin.', 'err');
      }
    } catch (e) {
      showToast('Error pin: ' + e.message, 'err');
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

  async function pullWatchlist() {
    const res = await gasGet('watchlist');
    if (res.ok) {
      pinnedList = Array.isArray(res.pinned) ? res.pinned : [];
      saveJson(LS.PINNED, pinnedList);
      updateHeaderPinButton();
      renderPinnedChips();
      const autoEl = document.getElementById('qpAutoScanList');
      if (autoEl) {
        autoEl.textContent = (Array.isArray(res.autoScan) && res.autoScan.length)
          ? res.autoScan.join(', ')
          : 'Kosong / menunggu scan';
      }
    }
    return res;
  async function ping() {
    const r = await gasGet({ action: 'ping' });
    if (r.ok) toast(`GAS aktif (${r.serverTimeWib || 'OK'})`);
    else toast(r.error || 'Ping gagal', true);
    return r;
  }

  async function syncWatchlistToServer() {
    const syms = pinnedList.map(it => it.symbol).filter(Boolean);
    const res = await gasPost('sync_watchlist', { symbols: syms });
    if (res.ok) {
      pinnedList = Array.isArray(res.pinned) ? res.pinned : [];
      saveJson(LS.PINNED, pinnedList);
      updateHeaderPinButton();
      renderPinnedChips();
      showToast(`Watchlist tersinkron (${pinnedList.length} koin pinned).`, 'ok');
    } else {
      showToast(res.error || 'Gagal sync watchlist.', 'err');
    }
  async function fetchWatchlist() {
    return gasGet({ action: 'watchlist', key: state.key });
  }

  async function runServerCheck(sym, tf, pushToTelegram) {
    if (!isConfigured()) {
      openModal();
      showToast('Isi Web App URL & Bridge Key terlebih dahulu.', 'warn');
      return null;
    }
    const cleanSym = normalizeSym(sym);
    const cleanTf = VALID_TFS.includes(tf) ? tf : '15m';
    const box = document.getElementById('qpServerCheckOut');
    if (box) box.innerHTML = `<span class="text-cyan-300">Mengecek analisis server GAS untuk ${esc(cleanSym)} ${esc(cleanTf)}...</span>`;

    try {
      const res = await gasPost('check_now', {
        symbol: cleanSym,
        tf: cleanTf,
        sendTelegram: Boolean(pushToTelegram)
      });
      if (!res.ok) {
        if (box) box.innerHTML = `<span class="text-rose-400">Error: ${esc(res.error || 'Gagal')}</span>`;
        showToast(res.error || 'Cek server gagal.', 'err');
        return null;
      }
      lastCheckSummary = res.summary;
      renderServerComparison(res.summary, res.sent);
      if (pushToTelegram && res.sent) showToast(`Snapshot server ${cleanSym} terkirim ke Telegram.`, 'ok');
      return res;
    } catch (e) {
      if (box) box.innerHTML = `<span class="text-rose-400">Error: ${esc(e.message)}</span>`;
      showToast('Cek server gagal: ' + e.message, 'err');
      return null;
    }
  async function fetchStats() {
    return gasGet({ action: 'stats', key: state.key });
  }

  async function loadServerStats() {
    const out = document.getElementById('qpStatsOut');
    if (out) out.innerHTML = '<span class="text-cyan-300">Memuat Dashboard_WinRate...</span>';
    try {
      const res = await gasGet('stats');
      if (!res.ok || (res.stats && res.stats.error)) {
        const msg = (res.stats && res.stats.error) || res.error || 'Gagal ambil stats.';
        if (out) out.innerHTML = `<span class="text-rose-400">${esc(msg)}</span>`;
        return;
      }
      const s = res.stats;
      if (out) {
        out.innerHTML = `
          <div class="grid grid-cols-3 gap-2 text-center mb-2">
            <div class="p-2 rounded bg-slate-900 border border-slate-800"><div class="text-[10px] text-slate-400">Sinyal</div><div class="font-bold text-white">${esc(s.totalSignals)}</div></div>
            <div class="p-2 rounded bg-slate-900 border border-slate-800"><div class="text-[10px] text-slate-400">W / L</div><div class="font-bold"><span class="text-emerald-400">${esc(s.wins)}</span> / <span class="text-rose-400">${esc(s.losses)}</span></div></div>
            <div class="p-2 rounded bg-slate-900 border border-slate-800"><div class="text-[10px] text-slate-400">Win Rate</div><div class="font-bold text-emerald-300">${esc(s.winRate)}</div></div>
          </div>
          <div class="flex items-center justify-between text-[11px] bg-slate-900/70 rounded px-2.5 py-1.5 border border-slate-800">
            <span>Total R: <strong class="text-cyan-300">${esc(s.totalR)}</strong> • PnL: <strong class="text-white">${esc(s.netPnl)}</strong></span>
            ${s.sheetUrl ? `<a href="${esc(s.sheetUrl)}" target="_blank" rel="noopener" class="text-cyan-400 underline hover:text-cyan-300">Buka Sheet ↗</a>` : ''}
          </div>`;
      }
    } catch (e) {
      if (out) out.innerHTML = `<span class="text-rose-400">${esc(e.message)}</span>`;
    }
  async function pinSymbol(symbol, permanent) {
    const sym = normalizeSymbol(symbol);
    if (!sym) throw new Error('Symbol tidak valid.');
    const r = await gasPost({ action: 'pin_symbol', symbol: sym, permanent: Boolean(permanent) });
    if (r.ok) toast(`Pinned ${sym} ke watchlist 24/7.`);
    else toast(r.error || 'Gagal pin symbol', true);
    return r;
  }

  async function maybeSendFastSpike(d) {
    const cfg = getConfig();
    if (!cfg.autoSpike || !isConfigured() || !d || !d.derivatives) return;
    const sym = normalizeSym(d.symbol);
    if (!sym) return;
    const tf = VALID_TFS.includes(d.timeframe) ? d.timeframe : '5m';
    const nowMs = Date.now();
    if (sym === 'XAUUSD' && !isXauMarketOpenClient(nowMs)) return;

    // Hindari kirim spike dari candle basi saat baru buka halaman
    if (d.candleTimeISO) {
      const cMs = Date.parse(d.candleTimeISO);
      if (Number.isFinite(cMs) && (nowMs - cMs) > tfMsOf(tf) * 2) return;
    }

    const chg = num(d.derivatives.priceChangePct);
    if (!Number.isFinite(chg)) return;
    const thr = sym === 'XAUUSD' ? 0.25 : (MAJOR_SYMBOLS.includes(sym) ? 0.65 : cfg.spikePctAlt);
    if (Math.abs(chg) < thr) return;

    const dir = chg >= 0 ? 'UP' : 'DOWN';
    const cds = loadJson(LS.SPIKE_CDS, {});
    const cdKey = sym + ':' + dir;
    if (cds[cdKey] && (nowMs - cds[cdKey]) < SPIKE_COOLDOWN_MS) return;

    cds[cdKey] = nowMs;
    saveJson(LS.SPIKE_CDS, cds);

    try {
      const liveP = num(d.price && (d.price.live || d.price.close));
      const rf = d.rfLatest;
      const res = await gasPost('fast_spike', {
        symbol: sym,
        tf: tf,
        direction: dir,
        changePct: chg,
        price: Number.isFinite(liveP) ? liveP : 0,
        source: normalizeFeedSource(sym, d.dataSource),
        rangeFilter: rf ? (rf.lastType !== 'NONE' ? `${rf.lastType} (${rf.barsAgo}b)` : (rf.isBull ? 'BULL' : 'BEAR')) : '',
        oiLabel: d.derivatives.quadrant ? d.derivatives.quadrant.label : 'OI Δ',
        oiDelta: Number.isFinite(num(d.derivatives.oiChangePct)) ? `${d.derivatives.oiChangePct >= 0 ? '+' : ''}${d.derivatives.oiChangePct.toFixed(2)}%` : '',
        autoPin: true
      });
      if (res.ok && res.sent) {
        showToast(`Fast spike ${sym} ${dir} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%) terkirim!`, 'info');
      }
    } catch (e) {
      // Hapus cooldown lokal jika request gagal agar bisa dicoba lagi
      delete cds[cdKey];
      saveJson(LS.SPIKE_CDS, cds);
    }
  }

  // ============================================================
  // 5. UI INJECTION & MODAL BOT SYNC
  // ============================================================

  function injectUI() {
    const headerBar = document.querySelector('header .flex.flex-wrap.items-center.gap-2');
    if (headerBar && !document.getElementById('qpSyncBtn')) {
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.id = 'qpPinBtn';
      pinBtn.title = 'Pin pair aktif agar dipantau GAS 24/7';
      pinBtn.className = 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-amber-500/50 text-xs font-mono text-slate-300 transition-colors';
      pinBtn.addEventListener('click', togglePinCurrentSymbol);

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.id = 'qpSyncBtn';
      syncBtn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-xs font-mono font-bold text-cyan-300 transition-colors';
      syncBtn.innerHTML = '<span id="qpConnDot" class="w-2 h-2 rounded-full bg-slate-500"></span><span>⚡ Bot Sync</span>';
      syncBtn.addEventListener('click', openModal);

      headerBar.appendChild(pinBtn);
      headerBar.appendChild(syncBtn);
    }

    const copyBtn = document.getElementById('copySignalBtn');
    if (copyBtn && !document.getElementById('qpSendAlertBtn')) {
      const wrap = document.createElement('div');
      wrap.className = 'flex items-center gap-1.5 shrink-0';
      copyBtn.parentElement.insertBefore(wrap, copyBtn);

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.id = 'qpSendAlertBtn';
      sendBtn.title = 'Kirim sinyal numerik langsung ke Telegram via GAS Bridge';
      sendBtn.className = 'px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 border border-emerald-400/40 text-xs font-mono font-bold text-white transition-colors';
      sendBtn.innerHTML = '<span>📨 Kirim Alert</span>';
      sendBtn.addEventListener('click', () => sendCurrentAlert(false));

      wrap.appendChild(sendBtn);
      wrap.appendChild(copyBtn);
    }

    if (!document.getElementById('qpModal')) {
      const modal = document.createElement('div');
      modal.id = 'qpModal';
      modal.className = 'hidden fixed inset-0 z-[70] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3';
      modal.innerHTML = `
        <div class="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#0b111e] border border-slate-700/80 shadow-2xl p-4 sm:p-5 text-xs font-mono text-slate-200 space-y-4">
          <div class="flex items-center justify-between border-b border-slate-800 pb-3">
            <div>
              <h3 class="text-sm font-extrabold text-white">⚡ QuantPulse ↔ GAS Bot Sync <span class="text-cyan-400">v${BRIDGE_VERSION}</span></h3>
              <p class="text-[11px] text-slate-400 mt-0.5">Kredensial hanya disimpan di localStorage browser kamu (aman untuk GitHub Pages).</p>
            </div>
            <button type="button" id="qpCloseModal" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300">✕</button>
          </div>

          <div class="space-y-2.5">
            <div>
              <label class="block text-[10px] text-slate-400 mb-1">Google Apps Script Web App URL (akhiran /exec)</label>
              <input id="qpUrlInput" type="url" placeholder="https://script.google.com/macros/s/.../exec" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500" />
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label class="block text-[10px] text-slate-400 mb-1">Bridge Key (hasil setupBridgeSecret())</label>
                <input id="qpKeyInput" type="password" placeholder="24 karakter key..." class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500" />
              </div>
              <div class="flex items-end gap-2">
                <button type="button" id="qpSavePingBtn" class="flex-1 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold">Simpan &amp; Tes</button>
                <button type="button" id="qpClearCfgBtn" class="px-3 py-2 rounded-lg bg-slate-800 hover:bg-rose-900/60 text-slate-300 border border-slate-700">Reset</button>
              </div>
            </div>
            <div id="qpPingStatus" class="p-2 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-400">Status: Belum diuji.</div>
          </div>

          <div class="border-t border-slate-800 pt-3 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <strong class="text-white">📌 Watchlist Pinned 24/7</strong>
              <div class="flex gap-1.5">
                <button type="button" id="qpPullWlBtn" class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200">Tarik Server</button>
                <button type="button" id="qpSyncWlBtn" class="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40">Sync Ke Bot</button>
              </div>
            </div>
            <div id="qpPinnedChips" class="flex flex-wrap gap-1.5 min-h-[26px] text-[11px] text-slate-500">Belum ada koin di-pin.</div>
            <div class="text-[10px] text-slate-400">Auto-scan GAS aktif: <span id="qpAutoScanList" class="text-slate-200">--</span></div>
          </div>

          <div class="border-t border-slate-800 pt-3 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <strong class="text-white">🧭 Sinkronisasi Sinyal: Web vs Server GAS</strong>
              <label class="inline-flex items-center gap-1.5 text-[10px] text-slate-300 cursor-pointer">
                <input id="qpCheckPushTg" type="checkbox" class="accent-cyan-400" />
                <span>Kirim Snapshot ke Telegram</span>
              </label>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" id="qpCheckNowBtn" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold">Cek Sinyal Pair Aktif</button>
              <button type="button" id="qpForceAlertBtn" class="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white font-bold">Kirim Paksa Plan Web</button>
              <button type="button" id="qpLoadStatsBtn" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700">Muat Win Rate</button>
            </div>
            <div id="qpServerCheckOut" class="p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-400">Klik "Cek Sinyal Pair Aktif" untuk membandingkan angka web vs logika bot server GAS.</div>
            <div id="qpStatsOut" class="text-[11px] text-slate-400"></div>
          </div>

          <div class="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-3">
            <label class="inline-flex items-center gap-2 text-[11px] cursor-pointer">
              <input id="qpAutoSpikeToggle" type="checkbox" class="accent-emerald-400" />
              <span>Auto-kirim <strong class="text-emerald-300">Fast Spike</strong> ke Telegram saat tab terbuka</span>
            </label>
            <div class="flex items-center gap-1.5 text-[11px]">
              <span class="text-slate-400">Min Δ Alt (%):</span>
              <input id="qpSpikePctInput" type="number" min="0.4" max="20" step="0.1" value="1.2" class="w-16 bg-slate-950 border border-slate-700 rounded px-2 py-1 text-white" />
            </div>
          </div>
        </div>`;
      document.body.appendChild(modal);

      modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
      document.getElementById('qpCloseModal').addEventListener('click', closeModal);
      document.getElementById('qpSavePingBtn').addEventListener('click', saveAndTestConfig);
      document.getElementById('qpClearCfgBtn').addEventListener('click', () => {
        localStorage.removeItem(LS.URL);
        localStorage.removeItem(LS.KEY);
        document.getElementById('qpUrlInput').value = '';
        document.getElementById('qpKeyInput').value = '';
        updateConnDot(false);
        setPingStatus('Konfigurasi dihapus dari browser.', 'warn');
      });
      document.getElementById('qpPullWlBtn').addEventListener('click', async () => {
        try { await pullWatchlist(); showToast('Watchlist ditarik dari GAS.', 'ok'); }
        catch (e) { showToast(e.message, 'err'); }
      });
      document.getElementById('qpSyncWlBtn').addEventListener('click', async () => {
        try { await syncWatchlistToServer(); }
        catch (e) { showToast(e.message, 'err'); }
      });
      document.getElementById('qpCheckNowBtn').addEventListener('click', () => {
        const st = getAppState();
        const pushTg = document.getElementById('qpCheckPushTg').checked;
        runServerCheck(st ? st.symbol : 'BTCUSDT', st ? st.timeframe : '15m', pushTg);
      });
      document.getElementById('qpForceAlertBtn').addEventListener('click', () => sendCurrentAlert(true));
      document.getElementById('qpLoadStatsBtn').addEventListener('click', loadServerStats);
      document.getElementById('qpAutoSpikeToggle').addEventListener('change', (e) => {
        localStorage.setItem(LS.AUTO_SPIKE, e.target.checked ? '1' : '0');
        showToast(e.target.checked ? 'Auto Fast Spike aktif.' : 'Auto Fast Spike nonaktif.', 'info');
      });
      document.getElementById('qpSpikePctInput').addEventListener('change', (e) => {
        const v = Math.max(0.4, Math.min(20, parseFloat(e.target.value) || 1.2));
        e.target.value = String(v);
        localStorage.setItem(LS.SPIKE_PCT_ALT, String(v));
      });
    }

    updateHeaderPinButton();
    updateConnDot(isConfigured());
    renderPinnedChips();
  async function unpinSymbol(symbol) {
    const sym = normalizeSymbol(symbol);
    const r = await gasPost({ action: 'unpin_symbol', symbol: sym });
    if (r.ok) toast(`Unpinned ${sym}.`);
    else toast(r.error || 'Gagal unpin symbol', true);
    return r;
  }

  function openModal() {
    const cfg = getConfig();
    const modal = document.getElementById('qpModal');
    if (!modal) return;
    document.getElementById('qpUrlInput').value = cfg.url;
    document.getElementById('qpKeyInput').value = cfg.key;
    document.getElementById('qpAutoSpikeToggle').checked = cfg.autoSpike;
    document.getElementById('qpSpikePctInput').value = String(cfg.spikePctAlt);
    renderPinnedChips();
    modal.classList.remove('hidden');
  async function syncWatchlist(symbols) {
    return gasPost({ action: 'sync_watchlist', symbols: Array.isArray(symbols) ? symbols : [] });
  }

  function closeModal() {
    const modal = document.getElementById('qpModal');
    if (modal) modal.classList.add('hidden');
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

  function setPingStatus(text, tone) {
    const el = document.getElementById('qpPingStatus');
    if (!el) return;
    const cls = tone === 'ok' ? 'text-emerald-300 border-emerald-500/40 bg-emerald-950/30'
      : (tone === 'err' ? 'text-rose-300 border-rose-500/40 bg-rose-950/30'
      : (tone === 'warn' ? 'text-amber-300 border-amber-500/40 bg-amber-950/30' : 'text-slate-400 border-slate-800 bg-slate-950'));
    el.className = 'p-2 rounded-lg border text-[11px] ' + cls;
    el.textContent = text;
  async function sendFastSpike(opts) {
    const p = Object.assign({ autoPin: state.autoPin }, opts || {});
    return gasPost(Object.assign({ action: 'fast_spike' }, p));
  }

  function updateConnDot(active) {
    const dot = document.getElementById('qpConnDot');
    if (!dot) return;
    dot.className = active ? 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse' : 'w-2 h-2 rounded-full bg-slate-500';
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

  function updateHeaderPinButton() {
    const btn = document.getElementById('qpPinBtn');
    const st = getAppState();
    if (!btn || !st) return;
    const sym = normalizeSym(st.symbol);
    const isCore = CORE_SYMBOLS.includes(sym);
    const isPinned = pinnedList.some(it => it.symbol === sym);
    if (isCore) {
      btn.textContent = '★ Core 24/7';
      btn.className = 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs font-mono text-emerald-300';
    } else if (isPinned) {
      btn.textContent = '📌 Pinned';
      btn.className = 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-xs font-mono font-bold text-amber-300';
    } else {
      btn.textContent = '📌 Pin 24/7';
      btn.className = 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-amber-500/50 text-xs font-mono text-slate-300';
    }
    if (res.ok) toast(`Alert ${d.symbol} ${d.direction} terkirim (${res.signalId || 'OK'}).`);
    else toast(res.error || 'Gagal mengirim alert.', true);
    return res;
  }

  function renderPinnedChips() {
    const box = document.getElementById('qpPinnedChips');
    if (!box) return;
    if (!pinnedList.length) {
      box.innerHTML = '<span class="text-slate-500">Belum ada altcoin di-pin. Klik "Pin 24/7" saat membuka chart altcoin.</span>';
  function renderSignalPreview() {
    const el = document.getElementById('qpBridgeSigPreview');
    if (!el) return;
    const parsed = readNormalizedSignal();
    if (!parsed.ok) {
      el.innerHTML = `<span style="color:#f59e0b;">${escHtml(parsed.error)}</span>`;
      return;
    }
    box.innerHTML = pinnedList.map(it => `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-200">
        <button type="button" data-qp-open="${esc(it.symbol)}" class="hover:underline font-bold">${esc(it.symbol)}</button>
        <button type="button" data-qp-unpin="${esc(it.symbol)}" class="text-rose-300 hover:text-rose-200 ml-0.5">×</button>
      </span>`).join('');
    box.querySelectorAll('[data-qp-open]').forEach(el => {
      el.addEventListener('click', () => {
        if (typeof selectSymbol === 'function') selectSymbol(el.dataset.qpOpen);
        closeModal();
      });
    });
    box.querySelectorAll('[data-qp-unpin]').forEach(el => {
      el.addEventListener('click', async () => {
        const s = el.dataset.qpUnpin;
        try {
          const res = await gasPost('unpin_symbol', { symbol: s });
          if (res.ok) {
            pinnedList = res.pinned || [];
            saveJson(LS.PINNED, pinnedList);
            renderPinnedChips();
            updateHeaderPinButton();
          }
        } catch (e) { showToast(e.message, 'err'); }
      });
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
  }

  function renderServerComparison(s, sent) {
    const box = document.getElementById('qpServerCheckOut');
    if (!box || !s) return;
    const st = getAppState();
    const w = st && st.latestData && st.latestData.symbol === s.symbol ? st.latestData : null;
    const bp = s.botPlan || null;
    const dec = typeof getDynamicDecimals === 'function' ? getDynamicDecimals(s.price) : 2;
    const warnVer = serverVersion && serverVersion !== BRIDGE_VERSION
      ? `<div class="text-amber-300 mb-1">⚠ Versi GAS (${esc(serverVersion)}) beda dari bridge web (v${BRIDGE_VERSION}) — deploy ulang Web App!</div>`
      : '';
    const webDir = w ? `${w.executionType || w.signal} @ ${fmtP(num(w.riskManagement && w.riskManagement.entry), dec)}` : '—';
    const srvDir = bp && bp.direction
      ? `${bp.direction} ${bp.execType} @ ${fmtP(num(bp.entry), dec)} (SL ${fmtP(num(bp.sl), dec)} | TP1 ${fmtP(num(bp.tp1), dec)})`
      : `Tidak ada setup (${esc(bp && bp.blockedReason ? bp.blockedReason : 'filter belum terpenuhi')})`;
    const matchTag = (w && bp && bp.direction)
      ? (w.signal === bp.direction ? '<span class="text-emerald-400 font-bold">SEARAH ✓</span>' : '<span class="text-amber-300 font-bold">BEDA ARAH ⚠</span>')
      : '';

    box.innerHTML = `
      ${warnVer}
      <div class="space-y-1">
        <div class="flex justify-between"><span class="text-slate-400">Pair / Feed Server:</span><strong class="text-white">${esc(s.symbol)} ${esc(s.tf)} (${esc(s.source)})</strong></div>
        <div class="flex justify-between"><span class="text-slate-400">Harga Live / Closed:</span><span>${esc(fmtP(s.price, dec))} • GW <strong>${s.goldenWave.bull ? 'BULL' : 'BEAR'}</strong> • RF <strong>${esc(s.rangeFilter.signal)}</strong></span></div>
        <div class="flex justify-between"><span class="text-slate-400">RSI / ADX / ST:</span><span>${esc(s.rsi)} / ${esc(bp ? bp.adx : '--')} / <strong>${esc(bp ? bp.stTrend : '--')}</strong></span></div>
        <div class="flex justify-between"><span class="text-slate-400">Sinyal Web (Live):</span><span class="text-cyan-300">${esc(webDir)}</span></div>
        <div class="flex justify-between"><span class="text-slate-400">Bot GAS (Closed):</span><span class="text-emerald-300">${esc(srvDir)} ${matchTag}</span></div>
        ${s.flow ? `<div>Flow (${esc(s.flow.source)}): <strong>${esc(s.flow.label)}</strong> (OI ${s.flow.oiDeltaPct >= 0 ? '+' : ''}${esc(s.flow.oiDeltaPct)}%)</div>` : ''}
        ${sent ? '<div class="text-emerald-400">✓ Snapshot terkirim ke Telegram.</div>' : ''}
      </div>`;
  }
    document.getElementById('qpBrSendSig').addEventListener('click', () => sendAlert());
    document.getElementById('qpBrCheckNow').addEventListener('click', () => checkNow(null, null, true));
    document.getElementById('qpBrPin').addEventListener('click', async () => {
      const p = readNormalizedSignal();
      if (!p.ok) return toast(p.error, true);
      try { await pinSymbol(p.data.symbol, false); } catch (err) { toast(err.message, true); }
    });

  async function saveAndTestConfig() {
    const url = document.getElementById('qpUrlInput').value.trim();
    const key = document.getElementById('qpKeyInput').value.trim();
    if (!url.startsWith('https://script.google.com/')) {
      setPingStatus('URL wajib diawali https://script.google.com/ ... /exec', 'err');
      return;
    }
    localStorage.setItem(LS.URL, url);
    localStorage.setItem(LS.KEY, key);
    setPingStatus('Menguji ping & autentikasi key...', 'info');
    try {
      const ping = await gasGet('ping', {}, true);
      serverVersion = ping.version || 'lama';
      if (!ping.ok) {
        updateConnDot(false);
        setPingStatus('Ping gagal: ' + (ping.error || 'Unknown'), 'err');
        return;
      }
      if (!ping.configured) {
        updateConnDot(false);
        setPingStatus('Server aktif, tetapi setupBridgeSecret() belum dijalankan di GAS!', 'warn');
        return;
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
      await pullWatchlist();
      updateConnDot(true);
      const verNote = serverVersion === BRIDGE_VERSION
        ? `Versi sinkron v${serverVersion}`
        : `⚠ GAS v${serverVersion} vs Web v${BRIDGE_VERSION} (deploy ulang New Version)`;
      setPingStatus(`Terhubung! ${ping.serverTimeWib} WIB • ${verNote}`, serverVersion === BRIDGE_VERSION ? 'ok' : 'warn');
      showToast('Koneksi Bridge GAS berhasil!', 'ok');
    } catch (e) {
      updateConnDot(false);
      setPingStatus('Gagal terhubung: ' + e.message, 'err');
    }
    });
  }

  // ============================================================
  // 6. DEEP-LINK TELEGRAM & WATCHER state.latestData
  // ============================================================

  function applyDeepLinkFromUrl() {
    const st = getAppState();
    if (!st) return;
    const params = new URLSearchParams(window.location.search);
    const rawSym = params.get('symbol');
    const rawTf = params.get('tf');

    let changed = false;
    if (rawTf && VALID_TFS.includes(rawTf)) {
      st.timeframe = rawTf;
      st.vsTimeframe = rawTf;
      const t1 = document.getElementById('chartTitleTf');
      const t2 = document.getElementById('hudTfBadge');
      if (t1) t1.textContent = rawTf;
      if (t2) t2.textContent = rawTf;
      if (typeof updateActiveButtons === 'function') updateActiveButtons();
      changed = true;
    }
    if (rawSym) {
      const sym = normalizeSym(rawSym);
      if (sym && typeof selectSymbol === 'function') {
        selectSymbol(sym);
        changed = true;
      }
    }
    if (changed && !rawSym && typeof refreshAllData === 'function') {
      refreshAllData();
    }
  function openModal() {
    ensureModal();
    document.getElementById('qpBrUrl').value = state.url;
    document.getElementById('qpBrKey').value = state.key;
    document.getElementById('qpBrAutoPin').checked = state.autoPin;
    renderSignalPreview();
    document.getElementById('qpBridgeModal').style.display = 'flex';
  }

  function pollStateChanges() {
    const st = getAppState();
    if (!st) return;
    updateHeaderPinButton();
    const d = st.latestData;
    if (!d) return;
    const rm = d.riskManagement || {};
    const sig = [d.symbol, d.timeframe, d.candleTimeISO, d.price && d.price.live, rm.entry, rm.stopLoss].join('|');
    if (sig !== lastRenderSig) {
      const isFirst = !hasBaselineData;
      lastRenderSig = sig;
      hasBaselineData = true;
      if (!isFirst) {
        maybeSendFastSpike(d);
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

  function boot() {
    injectUI();
    // Beri jeda tipis agar DOMContentLoaded index.html selesai inisialisasi default dulu
    setTimeout(applyDeepLinkFromUrl, 120);
    if (isConfigured()) {
      pullWatchlist().catch(() => {});
    }
    setInterval(pollStateChanges, 2000);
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  function init() {
    ensureModal();
    bindExistingHeaderButton();
  }

  // Expose API ringan untuk debugging di DevTools console
  window.QuantPulseBridge = {
    version: BRIDGE_VERSION,
    open: openModal,
    sendAlert: sendCurrentAlert,
    checkNow: runServerCheck,
    buildPayload: buildAlertPayloadFromState,
    pullWatchlist: pullWatchlist
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
