/* orion-screener.js - Orion-style Live Active Crypto Screener + Telegram Auto-Alert */
(() => {
  const CONFIG = {
    CONTAINER_ID: 'qp-orion-screener',
    GAS_WEBHOOK_URL: 'https://script.google.com/macros/s/AKfycbyc1u7sY5DOqSz5pzM4uPAF9DbtYrzwySFgoYMmgUb8ER5zjyigK-MpDnMkZ47Vu6Xj/exec',
    WEBHOOK_SECRET: '1E0VrFcI5uaxd6klyQxXmiz426Nt3qd96OOyLCoK2dZ2fM8fvoofnLltt',
    BINANCE_FAPI_BASE: 'https://fapi.binance.com', // Opsional: ganti ke URL Cloudflare Worker Anda bila ISP blokir fapi
    BINANCE_WS_URL: 'wss://fstream.binance.com/market/stream?streams=!miniTicker@arr/!markPrice@arr@1s',
    HYPERLIQUID_INFO_URL: 'https://api.hyperliquid.xyz/info',
    RISK_USD: 10,
    PULLBACK_PCT: 0.004,     // 0.4% limit pullback agar tidak mengejar harga pucuk
    SL_PCT: 0.012,           // 1.2% SL default (TP1 1.1R, TP2 2.0R, TP3 3.0R)
    COOLDOWN_MS: 30 * 60 * 1000, // 30 menit anti-spam per simbol
    MAX_ALERTS_PER_HOUR: 6,
    TOP_ENRICH_COUNT: 28,    // Batasi REST OI & sparkline hanya ke koin teraktif agar aman dari rate limit IP
    ENRICH_INTERVAL_MS: 45000,
    HL_POLL_MS: 5000,
    RENDER_MS: 1000,
    HISTORY_MAX_MS: 65 * 60 * 1000,
    STORAGE_FAV: 'qp_orion_favs',
    STORAGE_SENT: 'qp_orion_sent_ts',
    STORAGE_HOUR: 'qp_orion_hour_hits'
  };

  const state = {
    exchange: 'binance', // 'binance' | 'hyperliquid'
    search: '',
    chip: 'all', // 'all' | 'fav' | 'highVol' | 'oiSpike' | 'bigMovers' | 'highFund'
    sortCol: 'chg5m',
    sortDir: -1,
    rows: new Map(), // symbol -> data object
    history: new Map(), // symbol -> [{t, p, q, oi}]
    ws: null,
    hlTimer: null,
    enrichTimer: null,
    renderTimer: null,
    isEnriching: false,
    autoAlert: false,
    filters: { minChg5m: 1.5, minVol1dM: 15, minOiChg: 1.0 },
    favs: new Set(JSON.parse(localStorage.getItem(CONFIG.STORAGE_FAV) || '[]')),
    sentTs: JSON.parse(localStorage.getItem(CONFIG.STORAGE_SENT) || '{}'),
    connState: 'connecting'
  };

  const root = document.getElementById(CONFIG.CONTAINER_ID);
  if (!root) return;

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  }

  function fmtPrice(p) {
    if (!Number.isFinite(p) || p <= 0) return '—';
    if (p >= 1000) return '$' + p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (p >= 1) return '$' + p.toFixed(4);
    if (p >= 0.01) return '$' + p.toFixed(5);
    return '$' + p.toFixed(6);
  }

  function roundPrice(p) {
    if (!Number.isFinite(p)) return 0;
    if (p >= 1000) return Number(p.toFixed(2));
    if (p >= 1) return Number(p.toFixed(4));
    if (p >= 0.01) return Number(p.toFixed(5));
    return Number(p.toFixed(6));
  }

  function fmtUsdCompact(n) {
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(2) + 'K';
    return '$' + n.toFixed(0);
  }

  function fmtPct(v, digits = 2) {
    if (!Number.isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(digits) + '%';
  }

  function colorForSym(sym) {
    let h = 0;
    for (let i = 0; i < sym.length; i++) h = (h * 31 + sym.charCodeAt(i)) % 360;
    return `hsl(${h}, 60%, 42%)`;
  }

  function sparkSvg(points, isUp) {
    if (!points || points.length < 2) {
      return '<svg width="78" height="22" viewBox="0 0 78 22"><line x1="0" y1="11" x2="78" y2="11" stroke="#334155" stroke-width="1.2"/></svg>';
    }
    const min = Math.min(...points);
    const max = Math.max(...points);
    const span = max - min || 1;
    const coords = points.map((v, i) => {
      const x = (i / (points.length - 1)) * 76 + 1;
      const y = 20 - ((v - min) / span) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const stroke = isUp ? '#10b981' : '#ef4444';
    return `<svg width="78" height="22" viewBox="0 0 78 22"><polyline fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linejoin="round" points="${coords}"/></svg>`;
  }

  function toast(msg, isErr = false) {
    let el = document.getElementById('qp-orion-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'qp-orion-toast';
      el.className = 'or-toast';
      document.body.appendChild(el);
    }
    el.style.borderColor = isErr ? '#ef4444' : '#06b6d4';
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = 'none'; }, 4000);
  }

  function buildUI() {
    root.innerHTML = `
      <div class="or-header">
        <div class="or-brand">
          <span class="or-title">Active Crypto Screener</span>
          <div class="or-ex-switch">
            <button type="button" class="or-ex-btn active" data-ex="binance">Binance Futures</button>
            <button type="button" class="or-ex-btn" data-ex="hyperliquid">Hyperliquid</button>
          </div>
          <span class="or-count" id="or-count">0/0 Symbols</span>
        </div>
        <div class="or-status">
          <span class="or-dot" id="or-dot"></span>
          <span id="or-conn-label">Connecting...</span>
        </div>
      </div>

      <div class="or-toolbar">
        <input type="text" class="or-search" id="or-search" placeholder="Search symbol (BTC, MAGMA, ONG)...">
        <div class="or-chips">
          <button type="button" class="or-chip active" data-chip="all">All</button>
          <button type="button" class="or-chip" data-chip="fav">★ Fav</button>
          <button type="button" class="or-chip" data-chip="highVol">High Volume</button>
          <button type="button" class="or-chip" data-chip="oiSpike">OI Spike</button>
          <button type="button" class="or-chip" data-chip="bigMovers">Big Movers</button>
          <button type="button" class="or-chip" data-chip="highFund">High Funding</button>
          <button type="button" class="or-chip" id="or-tg-toggle">Auto Alert TG: OFF</button>
        </div>
      </div>

      <div class="or-alert-bar">
        <span style="color:#f59e0b;font-weight:700;">TG Filter:</span>
        <label>|CHG 5M| ≥ <input type="number" id="or-f-chg" step="0.1" value="${state.filters.minChg5m}">%</label>
        <label>VOL 1D ≥ <input type="number" id="or-f-vol" step="5" value="${state.filters.minVol1dM}">M</label>
        <label>|OI CHG| ≥ <input type="number" id="or-f-oi" step="0.5" value="${state.filters.minOiChg}">%</label>
        <span class="or-muted">Cooldown 30m/pair • Maks 6 alert/jam • Mode: Limit Pullback</span>
      </div>

      <div class="or-table-wrap">
        <table class="or-table">
          <thead>
            <tr>
              <th class="left sticky-col" data-sort="symbol">SYMBOL</th>
              <th class="left">24H TREND</th>
              <th data-sort="price">PRICE</th>
              <th data-sort="chg5m">CHG % (5M) ▼</th>
              <th data-sort="chg1h">CHG % (1H)</th>
              <th data-sort="chg1d">CHG % (1D)</th>
              <th data-sort="vol1h">VOL (1H)</th>
              <th data-sort="vol1d">VOL (1D)</th>
              <th data-sort="oiUsd">OI $</th>
              <th data-sort="oiChg">OI CHG %</th>
              <th data-sort="funding8h">FUND / 8H</th>
              <th class="left">SIGNAL / TG</th>
            </tr>
          </thead>
          <tbody id="or-tbody"></tbody>
        </table>
      </div>
    `;

    root.querySelectorAll('.or-ex-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (state.exchange === btn.dataset.ex) return;
        root.querySelectorAll('.or-ex-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        switchExchange(btn.dataset.ex);
      });
    });

    root.querySelectorAll('.or-chip[data-chip]').forEach(btn => {
      btn.addEventListener('click', () => {
        root.querySelectorAll('.or-chip[data-chip]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.chip = btn.dataset.chip;
        renderTable();
      });
    });

    document.getElementById('or-search').addEventListener('input', e => {
      state.search = e.target.value.trim().toUpperCase();
      renderTable();
    });

    document.getElementById('or-tg-toggle').addEventListener('click', e => {
      state.autoAlert = !state.autoAlert;
      e.target.classList.toggle('tg-on', state.autoAlert);
      e.target.textContent = state.autoAlert ? 'Auto Alert TG: ON' : 'Auto Alert TG: OFF';
      toast(state.autoAlert ? 'Auto Alert Telegram AKTIF (filter konfluensi + cooldown 30m).' : 'Auto Alert Telegram dimatikan.');
    });

    ['or-f-chg', 'or-f-vol', 'or-f-oi'].forEach(id => {
      document.getElementById(id).addEventListener('change', () => {
        state.filters.minChg5m = Number(document.getElementById('or-f-chg').value) || 0.5;
        state.filters.minVol1dM = Number(document.getElementById('or-f-vol').value) || 1;
        state.filters.minOiChg = Number(document.getElementById('or-f-oi').value) || 0;
      });
    });

    root.querySelectorAll('thead th[data-sort]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (state.sortCol === col) state.sortDir *= -1;
        else { state.sortCol = col; state.sortDir = col === 'symbol' ? 1 : -1; }
        root.querySelectorAll('thead th[data-sort]').forEach(h => {
          h.textContent = h.textContent.replace(/ [▲▼]$/, '');
        });
        th.textContent += state.sortDir === -1 ? ' ▼' : ' ▲';
        renderTable();
      });
    });

    document.getElementById('or-tbody').addEventListener('click', e => {
      const star = e.target.closest('.or-star');
      if (star) {
        e.stopPropagation();
        const s = star.dataset.sym;
        if (state.favs.has(s)) state.favs.delete(s); else state.favs.add(s);
        localStorage.setItem(CONFIG.STORAGE_FAV, JSON.stringify([...state.favs]));
        renderTable();
        return;
      }
      const sigBtn = e.target.closest('.or-sig-btn');
      if (sigBtn) {
        e.stopPropagation();
        const row = state.rows.get(sigBtn.dataset.sym);
        if (row) dispatchTelegramAlert(row, true);
        return;
      }
      const tr = e.target.closest('tr[data-sym]');
      if (tr) {
        const sym = tr.dataset.sym;
        const row = state.rows.get(sym);
        window.dispatchEvent(new CustomEvent('qp:selectSymbol', {
          detail: { symbol: sym, exchange: state.exchange, price: row ? row.price : 0 }
        }));
        toast(`Symbol dikirim ke chart: ${sym}`);
      }
    });
  }

  function setConn(status, label) {
    state.connState = status;
    const dot = document.getElementById('or-dot');
    const lbl = document.getElementById('or-conn-label');
    if (dot) dot.className = 'or-dot' + (status === 'live' ? ' live' : status === 'off' ? ' off' : '');
    if (lbl) lbl.textContent = label;
  }

  function pushSnapshot(sym, price, vol1d, oiUsd) {
    const now = Date.now();
    let arr = state.history.get(sym);
    if (!arr) { arr = []; state.history.set(sym, arr); }
    const last = arr[arr.length - 1];
    if (!last || now - last.t >= 10000) {
      arr.push({ t: now, p: price, q: vol1d, oi: oiUsd || 0 });
      while (arr.length && now - arr[0].t > CONFIG.HISTORY_MAX_MS) arr.shift();
    }
    const findAgo = (ms) => {
      const target = now - ms;
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].t <= target) return arr[i];
      }
      return arr[0];
    };
    const row = state.rows.get(sym);
    if (!row) return;
    const s5m = findAgo(5 * 60 * 1000);
    const s1h = findAgo(60 * 60 * 1000);
    if (s5m && s5m.p > 0 && now - s5m.t >= 20000) {
      row.chg5m = ((price - s5m.p) / s5m.p) * 100;
    }
    if (!row.chg1hFromKline && s1h && s1h.p > 0 && now - s1h.t >= 5 * 60 * 1000) {
      row.chg1h = ((price - s1h.p) / s1h.p) * 100;
    }
    if (state.exchange === 'hyperliquid' && s5m && s5m.oi > 0 && oiUsd > 0 && now - s5m.t >= 20000) {
      row.oiChg = ((oiUsd - s5m.oi) / s5m.oi) * 100;
    }
  }

  function stopFeeds() {
    if (state.ws) { try { state.ws.close(); } catch (_) {} state.ws = null; }
    clearInterval(state.hlTimer); state.hlTimer = null;
    clearInterval(state.enrichTimer); state.enrichTimer = null;
  }

  function switchExchange(ex) {
    stopFeeds();
    state.exchange = ex;
    state.rows.clear();
    state.history.clear();
    setConn('connecting', 'Connecting...');
    renderTable();
    if (ex === 'binance') startBinance();
    else startHyperliquid();
  }

  async function startBinance() {
    try {
      const [tRes, pRes] = await Promise.all([
        fetch(`${CONFIG.BINANCE_FAPI_BASE}/fapi/v1/ticker/24hr`),
        fetch(`${CONFIG.BINANCE_FAPI_BASE}/fapi/v1/premiumIndex`)
      ]);
      if (tRes.ok) {
        const tickers = await tRes.json();
        tickers.forEach(t => {
          if (!/(USDT|USDC)$/.test(t.symbol) || /_\d{6}$/.test(t.symbol)) return;
          const price = Number(t.lastPrice);
          const vol1d = Number(t.quoteVolume);
          if (!(price > 0)) return;
          state.rows.set(t.symbol, {
            symbol: t.symbol,
            price,
            prevPrice: price,
            chg5m: null,
            chg1h: null,
            chg1hFromKline: false,
            chg1d: Number(t.priceChangePercent) || 0,
            vol1h: null,
            vol1d,
            oiUsd: null,
            oiChg: null,
            funding8h: null,
            spark: null,
            flash: ''
          });
          pushSnapshot(t.symbol, price, vol1d, 0);
        });
      }
      if (pRes.ok) {
        const prems = await pRes.json();
        prems.forEach(m => {
          const r = state.rows.get(m.symbol);
          if (r) r.funding8h = (Number(m.lastFundingRate) || 0) * 100;
        });
      }
      renderTable();
      enrichTopBinance();
    } catch (e) {
      setConn('off', 'REST Blocked/Error (cek Proxy / coba Hyperliquid)');
    }

    connectBinanceWS();
    state.enrichTimer = setInterval(enrichTopBinance, CONFIG.ENRICH_INTERVAL_MS);
  }

  function connectBinanceWS() {
    if (state.exchange !== 'binance') return;
    const ws = new WebSocket(CONFIG.BINANCE_WS_URL);
    state.ws = ws;

    ws.onopen = () => setConn('live', 'Connected (Binance WS)');
    ws.onmessage = evt => {
      let msg;
      try { msg = JSON.parse(evt.data); } catch (_) { return; }
      const stream = msg.stream || '';
      const arr = Array.isArray(msg.data) ? msg.data : [];

      if (stream.includes('miniTicker')) {
        for (let i = 0; i < arr.length; i++) {
          const t = arr[i];
          if (t.st !== undefined && t.st !== 1) continue; // Hanya USD-M Perpetual
          if (!/(USDT|USDC)$/.test(t.s) || /_\d{6}$/.test(t.s)) continue;
          const price = Number(t.c);
          const open = Number(t.o);
          const vol1d = Number(t.q) || 0;
          if (!(price > 0)) continue;
          let r = state.rows.get(t.s);
          if (!r) {
            r = { symbol: t.s, price, prevPrice: price, chg5m: null, chg1h: null, chg1hFromKline: false, chg1d: 0, vol1h: null, vol1d, oiUsd: null, oiChg: null, funding8h: null, spark: null, flash: '' };
            state.rows.set(t.s, r);
          } else {
            if (price > r.price) r.flash = 'up';
            else if (price < r.price) r.flash = 'down';
            r.prevPrice = r.price;
            r.price = price;
            r.vol1d = vol1d;
          }
          if (open > 0) r.chg1d = ((price - open) / open) * 100;
          pushSnapshot(t.s, price, vol1d, r.oiUsd || 0);
        }
      } else if (stream.includes('markPrice')) {
        for (let i = 0; i < arr.length; i++) {
          const m = arr[i];
          const r = state.rows.get(m.s);
          if (r && m.r !== undefined) r.funding8h = (Number(m.r) || 0) * 100;
        }
      }
    };
    ws.onerror = () => setConn('off', 'WS Error');
    ws.onclose = () => {
      if (state.exchange !== 'binance') return;
      setConn('connecting', 'Reconnecting...');
      setTimeout(connectBinanceWS, 3500);
    };
  }

  async function enrichTopBinance() {
    if (state.exchange !== 'binance' || state.isEnriching || document.visibilityState !== 'visible') return;
    state.isEnriching = true;
    try {
      const candidates = [...state.rows.values()]
        .filter(r => r.vol1d >= 3e6)
        .sort((a, b) => Math.abs(b.chg5m ?? b.chg1d * 0.1) - Math.abs(a.chg5m ?? a.chg1d * 0.1))
        .slice(0, CONFIG.TOP_ENRICH_COUNT);

      for (let i = 0; i < candidates.length; i += 3) {
        if (state.exchange !== 'binance') break;
        const batch = candidates.slice(i, i + 3);
        await Promise.all(batch.map(async r => {
          try {
            const [kRes, oiRes] = await Promise.all([
              fetch(`${CONFIG.BINANCE_FAPI_BASE}/fapi/v1/klines?symbol=${encodeURIComponent(r.symbol)}&interval=1h&limit=24`),
              fetch(`${CONFIG.BINANCE_FAPI_BASE}/futures/data/openInterestHist?symbol=${encodeURIComponent(r.symbol)}&period=5m&limit=4`)
            ]);
            if (kRes.ok) {
              const kl = await kRes.json();
              if (Array.isArray(kl) && kl.length >= 2) {
                r.spark = kl.map(c => Number(c[4]));
                const cur = kl[kl.length - 1];
                const prev = kl[kl.length - 2];
                const prevClose = Number(prev[4]);
                if (prevClose > 0) {
                  r.chg1h = ((r.price - prevClose) / prevClose) * 100;
                  r.chg1hFromKline = true;
                }
                r.vol1h = Number(cur[7]) || 0;
              }
            }
            if (oiRes.ok) {
              const ois = await oiRes.json();
              if (Array.isArray(ois) && ois.length >= 2) {
                const last = Number(ois[ois.length - 1].sumOpenInterestValue) || 0;
                const first = Number(ois[0].sumOpenInterestValue) || 0;
                r.oiUsd = last;
                if (first > 0) r.oiChg = ((last - first) / first) * 100;
              }
            }
          } catch (_) {}
        }));
        await new Promise(res => setTimeout(res, 220));
      }
      if (state.autoAlert) scanAndAlert();
    } finally {
      state.isEnriching = false;
    }
  }

  async function startHyperliquid() {
    await pollHyperliquid();
    state.hlTimer = setInterval(pollHyperliquid, CONFIG.HL_POLL_MS);
  }

  async function pollHyperliquid() {
    if (state.exchange !== 'hyperliquid' || document.visibilityState !== 'visible') return;
    try {
      const res = await fetch(CONFIG.HYPERLIQUID_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const [meta, ctxs] = await res.json();
      const universe = meta.universe || [];
      for (let i = 0; i < universe.length; i++) {
        const u = universe[i];
        const ctx = ctxs[i];
        if (!u || !ctx || u.isDelisted) continue;
        const sym = u.name;
        const price = Number(ctx.markPx) || 0;
        const prevDay = Number(ctx.prevDayPx) || 0;
        const vol1d = Number(ctx.dayNtlVlm) || 0;
        const oiUsd = (Number(ctx.openInterest) || 0) * price; // openInterest Hyperliquid = unit koin
        const funding8h = (Number(ctx.funding) || 0) * 8 * 100; // Konversi hourly -> ekuivalen 8h
        const chg1d = prevDay > 0 ? ((price - prevDay) / prevDay) * 100 : 0;

        let r = state.rows.get(sym);
        if (!r) {
          r = { symbol: sym, price, prevPrice: price, chg5m: null, chg1h: null, chg1hFromKline: false, chg1d, vol1h: null, vol1d, oiUsd, oiChg: null, funding8h, spark: null, flash: '' };
          state.rows.set(sym, r);
        } else {
          if (price > r.price) r.flash = 'up';
          else if (price < r.price) r.flash = 'down';
          r.prevPrice = r.price;
          r.price = price;
          r.chg1d = chg1d;
          r.vol1d = vol1d;
          r.oiUsd = oiUsd;
          r.funding8h = funding8h;
        }
        pushSnapshot(sym, price, vol1d, oiUsd);
        const h = state.history.get(sym);
        if (h && h.length >= 2) r.spark = h.slice(-30).map(pt => pt.p);
      }
      setConn('live', 'Connected (Hyperliquid API)');
      if (state.autoAlert) scanAndAlert();
    } catch (e) {
      setConn('off', 'Hyperliquid API Error');
    }
  }

  function evalSignal(r) {
    if (!(r.vol1d >= state.filters.minVol1dM * 1e6)) return null;
    if (!Number.isFinite(r.chg5m)) return null;
    if (Math.abs(r.chg5m) < state.filters.minChg5m) return null;
    const hasOi = Number.isFinite(r.oiChg);
    if (state.filters.minOiChg > 0 && (!hasOi || Math.abs(r.oiChg) < state.filters.minOiChg)) return null;

    const dir = r.chg5m > 0 ? 'BUY' : 'SELL';
    let tag = dir === 'BUY' ? 'MOMENTUM BUY' : 'MOMENTUM SELL';
    if (hasOi && r.chg5m > 0 && r.oiChg > 0) tag = 'LONGS IN';
    if (hasOi && r.chg5m > 0 && r.oiChg < 0) tag = 'SHORT SQZ';
    if (hasOi && r.chg5m < 0 && r.oiChg > 0) tag = 'SHORTS IN';
    return { dir, tag };
  }

  function canSendAuto(sym) {
    const now = Date.now();
    if (state.sentTs[sym] && now - state.sentTs[sym] < CONFIG.COOLDOWN_MS) return false;
    const hits = JSON.parse(localStorage.getItem(CONFIG.STORAGE_HOUR) || '[]')
      .filter(ts => now - ts < 3600000);
    return hits.length < CONFIG.MAX_ALERTS_PER_HOUR;
  }

  function markSent(sym) {
    const now = Date.now();
    state.sentTs[sym] = now;
    localStorage.setItem(CONFIG.STORAGE_SENT, JSON.stringify(state.sentTs));
    const hits = JSON.parse(localStorage.getItem(CONFIG.STORAGE_HOUR) || '[]')
      .filter(ts => now - ts < 3600000);
    hits.push(now);
    localStorage.setItem(CONFIG.STORAGE_HOUR, JSON.stringify(hits));
  }

  function scanAndAlert() {
    for (const r of state.rows.values()) {
      const sig = evalSignal(r);
      if (sig && canSendAuto(r.symbol)) {
        dispatchTelegramAlert(r, false, sig);
        break; // Kirim maks 1 per siklus scan agar rapi
      }
    }
  }

  async function dispatchTelegramAlert(r, manual = false, sigObj = null) {
    const dir = sigObj ? sigObj.dir : ((r.chg5m ?? r.chg1d) >= 0 ? 'BUY' : 'SELL');
    const tag = sigObj ? sigObj.tag : (manual ? 'MANUAL-ORION' : 'ORION-ALERT');
    if (!CONFIG.GAS_WEBHOOK_URL.includes('/exec')) {
      toast('Isi CONFIG.GAS_WEBHOOK_URL terlebih dulu.', true);
      return;
    }

    const entry = dir === 'BUY' ? r.price * (1 - CONFIG.PULLBACK_PCT) : r.price * (1 + CONFIG.PULLBACK_PCT);
    const risk = entry * CONFIG.SL_PCT;
    const sl = dir === 'BUY' ? entry - risk : entry + risk;
    const tp1 = dir === 'BUY' ? entry + risk * 1.1 : entry - risk * 1.1;
    const tp2 = dir === 'BUY' ? entry + risk * 2.0 : entry - risk * 2.0;
    const tp3 = dir === 'BUY' ? entry + risk * 3.0 : entry - risk * 3.0;

    const payload = {
      action: 'orion_alert',
      secret: CONFIG.WEBHOOK_SECRET,
      mode: 'ORION_SCAN',
      symbol: r.symbol,
      tf: '5m',
      direction: dir,
      exec_type: 'LIMIT',
      score: `${tag} (${fmtPct(r.chg5m ?? 0)})`,
      feed_source: state.exchange === 'binance' ? 'Binance Futures WS' : 'Hyperliquid Perp API',
      signal_price: roundPrice(r.price),
      entry: roundPrice(entry),
      sl: roundPrice(sl),
      tp1: roundPrice(tp1),
      tp2: roundPrice(tp2),
      tp3: roundPrice(tp3),
      rr1: 1.10, rr2: 2.00, rr3: 3.00,
      risk_usd: CONFIG.RISK_USD,
      vol1d: fmtUsdCompact(r.vol1d),
      oi_usd: fmtUsdCompact(r.oiUsd),
      oi_chg: fmtPct(r.oiChg),
      funding_8h: fmtPct(r.funding8h, 4),
      manual
    };

    try {
      // Gunakan text/plain agar Google Apps Script tidak terkena blokir CORS preflight
      await fetch(CONFIG.GAS_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      if (!manual) markSent(r.symbol);
      toast(`Alert terkirim ke TradingBot/TG: ${r.symbol} (${dir})`);
    } catch (err) {
      toast(`Gagal kirim ke Apps Script: ${err.message}`, true);
    }
  }

  function getFilteredSorted() {
    let list = [...state.rows.values()];
    if (state.search) list = list.filter(r => r.symbol.includes(state.search));
    if (state.chip === 'fav') list = list.filter(r => state.favs.has(r.symbol));
    else if (state.chip === 'highVol') list = list.filter(r => r.vol1d >= 20e6);
    else if (state.chip === 'oiSpike') list = list.filter(r => Math.abs(r.oiChg || 0) >= 1.5);
    else if (state.chip === 'bigMovers') list = list.filter(r => Math.abs(r.chg5m ?? 0) >= 0.8 || Math.abs(r.chg1d) >= 8);
    else if (state.chip === 'highFund') list = list.filter(r => Math.abs(r.funding8h || 0) >= 0.03);

    const col = state.sortCol;
    const dir = state.sortDir;
    list.sort((a, b) => {
      if (col === 'symbol') return a.symbol.localeCompare(b.symbol) * dir;
      const av = Number.isFinite(a[col]) ? a[col] : -Infinity;
      const bv = Number.isFinite(b[col]) ? b[col] : -Infinity;
      return (av - bv) * dir;
    });
    return list;
  }

  function renderTable() {
    const tbody = document.getElementById('or-tbody');
    const countEl = document.getElementById('or-count');
    if (!tbody || !countEl) return;
    const allCount = state.rows.size;
    const list = getFilteredSorted();
    countEl.textContent = `${list.length}/${allCount} Symbols`;

    const shown = list.slice(0, 80); // Batasi render DOM 80 baris agar tetap ringan di HP
    tbody.innerHTML = shown.map(r => {
      const sig = evalSignal(r);
      const isFav = state.favs.has(r.symbol);
      const flashCls = r.flash === 'up' ? 'or-flash-up' : r.flash === 'down' ? 'or-flash-down' : '';
      r.flash = '';
      const pctCls = v => !Number.isFinite(v) ? 'or-muted' : v >= 0 ? 'or-up' : 'or-down';
      const ico = esc(r.symbol.slice(0, 2));
      const badge = sig ? `<span class="or-pill ${sig.dir === 'BUY' ? 'buy' : 'sell'}">${esc(sig.tag)}</span>` : '';
      return `
        <tr data-sym="${esc(r.symbol)}">
          <td class="left sticky-col">
            <div class="or-sym-cell">
              <button type="button" class="or-star ${isFav ? 'fav' : ''}" data-sym="${esc(r.symbol)}" title="Favorit">★</button>
              <span class="or-badge-ico" style="background:${colorForSym(r.symbol)}">${ico}</span>
              <span>${esc(r.symbol)}</span>
            </div>
          </td>
          <td class="left">${sparkSvg(r.spark, (r.chg1d || 0) >= 0)}</td>
          <td class="${flashCls}">${fmtPrice(r.price)}</td>
          <td class="${pctCls(r.chg5m)}">${fmtPct(r.chg5m)}</td>
          <td class="${pctCls(r.chg1h)}">${fmtPct(r.chg1h)}</td>
          <td class="${pctCls(r.chg1d)}">${fmtPct(r.chg1d)}</td>
          <td>${fmtUsdCompact(r.vol1h)}</td>
          <td>${fmtUsdCompact(r.vol1d)}</td>
          <td>${fmtUsdCompact(r.oiUsd)}</td>
          <td class="${pctCls(r.oiChg)}">${fmtPct(r.oiChg)}</td>
          <td class="${pctCls(r.funding8h)}">${fmtPct(r.funding8h, 4)}</td>
          <td class="left">${badge}<button type="button" class="or-sig-btn" data-sym="${esc(r.symbol)}">TG</button></td>
        </tr>
      `;
    }).join('');
  }

  buildUI();
  startBinance();
  state.renderTimer = setInterval(() => {
    if (document.visibilityState === 'visible') renderTable();
  }, CONFIG.RENDER_MS);
})();
