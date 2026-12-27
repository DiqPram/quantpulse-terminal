/**
 * quantpulse-bridge.js
 * Menghubungkan QuantPulse Terminal (GitHub Pages) <-> Bot Alert GAS & Telegram
 * - Aman untuk repo publik: URL Web App & Bridge Key disimpan di localStorage browser saja
 * - Mendukung Deep Link dari Telegram: ?symbol=SAHARAUSDT&tf=5m
 * - Auto-pin koin & auto-push lonjakan cepat (>1.5%) saat tab browser terbuka
 */
(function () {
  const LS_KEY = 'qp_gas_bridge_v1';
  const LS_SPIKE = 'qp_last_spike_v1';

  const defaultCfg = {
    gasUrl: '',
    bridgeKey: '',
    autoPinOnOpen: true,
    autoSpikeAlert: true,
    spikeThresholdPct: 1.5
  };

  function loadCfg() {
    try {
      return Object.assign({}, defaultCfg, JSON.parse(localStorage.getItem(LS_KEY) || '{}'));
    } catch (e) {
      return Object.assign({}, defaultCfg);
    }
  }

  function saveCfg(cfg) {
    localStorage.setItem(LS_KEY, JSON.stringify(cfg));
  }

  function normalizeSymbol(raw) {
    const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!s) return '';
    if (s === 'XAUUSD' || s === 'GOLD') return 'XAUUSD';
    if (s.endsWith('USDT') && s.length >= 6) return s;
    if (/^[A-Z0-9]{2,10}$/.test(s)) return s + 'USDT';
    return '';
  }

  function findSymbolInput() {
    const inputs = Array.from(document.querySelectorAll('input[type="text"], input:not([type])'));
    for (const el of inputs) {
      const val = String(el.value || '').trim().toUpperCase();
      const ph = String(el.placeholder || '').toUpperCase();
      if (/^[A-Z0-9]{2,15}(USDT|USD)$/.test(val) || ph.includes('USDT') || ph.includes('BTC')) {
        return el;
      }
    }
    return null;
  }

  function getActiveSymbol() {
    const el = findSymbolInput();
    if (el && el.value) {
      const s = normalizeSymbol(el.value);
      if (s) return s;
    }
    const qs = new URLSearchParams(location.search).get('symbol');
    if (qs) return normalizeSymbol(qs);
    const m = document.body.innerText.match(/\b([A-Z0-9]{2,12}USDT|XAUUSD)\b/);
    return m ? m[1] : 'BTCUSDT';
  }

  function getActiveTf() {
    const btns = Array.from(document.querySelectorAll('button'));
    for (const b of btns) {
      const txt = b.textContent.trim();
      if (/^(5m|15m|30m|1H)$/i.test(txt)) {
        const cls = (b.className || '').toLowerCase();
        const styleBg = getComputedStyle(b).backgroundColor || '';
        if (cls.includes('active') || cls.includes('selected') || cls.includes('teal') || cls.includes('cyan') ||
            styleBg.includes('0, 18') || styleBg.includes('0, 21') || styleBg.includes('20, 184') || styleBg.includes('6, 182')) {
          return txt === '1h' ? '1H' : txt;
        }
      }
    }
    return new URLSearchParams(location.search).get('tf') || '15m';
  }

  function applyDeepLink() {
    const qs = new URLSearchParams(location.search);
    const sym = normalizeSymbol(qs.get('symbol'));
    const tf = qs.get('tf');
    if (!sym && !tf) return;

    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      let ok = false;
      if (sym) {
        const input = findSymbolInput();
        if (input) {
          input.value = sym;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const goBtn = Array.from(document.querySelectorAll('button'))
            .find((b) => /^go$/i.test(b.textContent.trim()));
          if (goBtn) goBtn.click();
          ok = true;
        }
      }
      if (tf) {
        const tfBtn = Array.from(document.querySelectorAll('button'))
          .find((b) => b.textContent.trim().toLowerCase() === tf.toLowerCase());
        if (tfBtn) tfBtn.click();
      }
      if (ok || tries >= 8) clearInterval(timer);
    }, 450);
  }

  // Gunakan text/plain agar bebas CORS preflight OPTIONS di GitHub Pages -> GAS
  async function gasPost(payload) {
    const cfg = loadCfg();
    if (!cfg.gasUrl || !cfg.bridgeKey) throw new Error('Isi GAS Web App URL & Bridge Key terlebih dahulu.');
    const res = await fetch(cfg.gasUrl.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ key: cfg.bridgeKey.trim() }, payload))
    });
    return res.json();
  }

  async function gasGet(params) {
    const cfg = loadCfg();
    if (!cfg.gasUrl || !cfg.bridgeKey) throw new Error('Isi GAS Web App URL & Bridge Key terlebih dahulu.');
    const q = new URLSearchParams(Object.assign({ key: cfg.bridgeKey.trim() }, params));
    const sep = cfg.gasUrl.includes('?') ? '&' : '?';
    const res = await fetch(cfg.gasUrl.trim() + sep + q.toString());
    return res.json();
  }

  function extractVisibleSignal() {
    const txt = document.body.innerText || '';
    const num = (re) => {
      const m = txt.match(re);
      if (!m) return 0;
      const v = parseFloat(String(m[1]).replace(/,/g, ''));
      return isFinite(v) ? v : 0;
    };
    const symbol = getActiveSymbol();
    const tf = getActiveTf();
    const isSell = /SELL LIMIT|STRONG BEARISH/i.test(txt) && !/BUY LIMIT\s*\(/i.test(txt);
    const direction = isSell ? 'SELL' : 'BUY';
    const execType = /(BUY|SELL)\s+LIMIT/i.test(txt) ? 'LIMIT' : 'NOW';
    const entry = num(/(?:BUY|SELL)\s+LIMIT\s*\([^)]*\)[\s\S]{0,60}?([0-9]+\.[0-9]+)/i);
    const sl = num(/STOP LOSS[\s\S]{0,60}?([0-9]+\.[0-9]+)/i);
    const tp1 = num(/TAKE PROFIT 1[\s\S]{0,45}?([0-9]+\.[0-9]+)/i);
    const tp2 = num(/TAKE PROFIT 2[\s\S]{0,45}?([0-9]+\.[0-9]+)/i);
    const tp3 = num(/TAKE PROFIT 3[\s\S]{0,45}?([0-9]+\.[0-9]+)/i);
    const priceDelta = num(/Price\s*Δ[:\s]*([+-]?[0-9]+\.[0-9]+)\s*%/i);
    const oiDelta = num(/OI\s*Δ[:\s]*([+-]?[0-9]+\.[0-9]+)\s*%/i);
    const flowMatch = txt.match(/\b(LONGS ENTERING|SHORTS ENTERING|SHORTS COVERING|LONGS CLOSING)\b/i);
    const rfMatch = txt.match(/Range Filter[\s\S]{0,60}?Sinyal[:\s]*(BUY|SELL)/i);

    return {
      symbol,
      tf,
      direction,
      execType,
      entry,
      sl,
      tp1,
      tp2,
      tp3,
      priceDelta,
      oiDelta,
      oiFlow: flowMatch ? flowMatch[1].toUpperCase() : '',
      rangeFilter: rfMatch ? rfMatch[1].toUpperCase() : ''
    };
  }

  // Pantau pergerakan cepat pada tab aktif (jika harga melonjak >= threshold % dari baseline)
  let baselineMap = {};
  let lastSeenSym = '';

  function startLiveMonitor() {
    setInterval(async () => {
      const cfg = loadCfg();
      if (!cfg.gasUrl || !cfg.bridgeKey) return;
      const sym = getActiveSymbol();
      if (!sym) return;

      // Auto-pin ketika user mengganti pair (mis. buka SAHARAUSDT)
      if (sym !== lastSeenSym) {
        lastSeenSym = sym;
        if (cfg.autoPinOnOpen && !['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'].includes(sym)) {
          gasPost({ action: 'pin_symbol', symbol: sym }).catch(() => {});
        }
      }

      if (!cfg.autoSpikeAlert) return;
      const txt = document.body.innerText || '';
      const pm = txt.match(new RegExp(sym + '\\s+(?:5m|15m|30m|1H)\\s+([0-9]+\\.[0-9]+)', 'i'));
      if (!pm) return;
      const price = parseFloat(pm[1]);
      if (!isFinite(price) || price <= 0) return;

      const base = baselineMap[sym];
      const now = Date.now();
      if (!base || now - base.ts > 300000) {
        baselineMap[sym] = { price, ts: now };
        return;
      }

      const chgPct = ((price - base.price) / base.price) * 100;
      if (Math.abs(chgPct) >= Number(cfg.spikeThresholdPct || 1.5)) {
        const lastSent = JSON.parse(localStorage.getItem(LS_SPIKE) || '{}');
        const dir = chgPct > 0 ? 'UP' : 'DOWN';
        const key = sym + '_' + dir;
        if (lastSent[key] && now - lastSent[key] < 900000) return; // 15 menit cooldown lokal

        const sig = extractVisibleSignal();
        baselineMap[sym] = { price, ts: now };
        try {
          const out = await gasPost({
            action: 'fast_spike',
            symbol: sym,
            tf: getActiveTf(),
            direction: dir,
            changePct: chgPct,
            price,
            oiDelta: sig.oiDelta ? (sig.oiDelta >= 0 ? '+' : '') + sig.oiDelta + '%' : '',
            oiLabel: sig.oiFlow,
            rangeFilter: sig.rangeFilter
          });
          if (out && out.ok) {
            lastSent[key] = now;
            localStorage.setItem(LS_SPIKE, JSON.stringify(lastSent));
          }
        } catch (e) {}
      }
    }, 15000);
  }

  function injectUI() {
    const pill = document.createElement('button');
    pill.id = 'qp-bot-sync-pill';
    pill.innerHTML = '⚡ Bot Sync';
    pill.style.cssText =
      'position:fixed;bottom:14px;right:14px;z-index:9999;background:#0d1a24;color:#00d4aa;' +
      'border:1px solid #00d4aa;border-radius:999px;padding:7px 14px;font:600 12px/1 system-ui,sans-serif;' +
      'cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.45);';
    document.body.appendChild(pill);

    const modal = document.createElement('div');
    modal.id = 'qp-bot-sync-modal';
    modal.style.cssText =
      'display:none;position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.65);' +
      'align-items:center;justify-content:center;padding:16px;';
    modal.innerHTML = `
      <div style="width:100%;max-width:420px;background:#0c141d;color:#e2e8f0;border:1px solid #1e3346;border-radius:12px;padding:18px;font-family:system-ui,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,.6);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <div style="font-weight:700;font-size:14px;color:#00d4aa;">⚡ QuantPulse ↔ Telegram Bot GAS</div>
          <button id="qp-close-modal" style="background:none;border:none;color:#94a3b8;font-size:18px;cursor:pointer;">✕</button>
        </div>

        <label style="font-size:11px;color:#94a3b8;">GAS Web App URL (/exec)</label>
        <input id="qp-gas-url" type="text" placeholder="https://script.google.com/macros/s/.../exec"
          style="width:100%;box-sizing:border-box;margin:4px 0 10px;padding:8px;border-radius:6px;border:1px solid #263d52;background:#070d14;color:#f8fafc;font-size:12px;" />

        <label style="font-size:11px;color:#94a3b8;">Bridge Key (dari fungsi setupBridgeSecret)</label>
        <input id="qp-gas-key" type="password" placeholder="Masukkan Bridge Key"
          style="width:100%;box-sizing:border-box;margin:4px 0 10px;padding:8px;border-radius:6px;border:1px solid #263d52;background:#070d14;color:#f8fafc;font-size:12px;" />

        <div style="display:flex;gap:12px;font-size:11px;margin-bottom:10px;flex-wrap:wrap;">
          <label><input id="qp-autopin" type="checkbox" /> Auto-pin koin dibuka</label>
          <label><input id="qp-autospike" type="checkbox" /> Auto-push spike &ge;
            <input id="qp-spikepct" type="number" step="0.1" min="0.5" max="15" style="width:44px;background:#070d14;color:#f8fafc;border:1px solid #263d52;border-radius:4px;padding:1px 4px;font-size:11px;" />%
          </label>
        </div>

        <button id="qp-save-btn" style="width:100%;padding:8px;border:none;border-radius:6px;background:#00d4aa;color:#052e27;font-weight:700;cursor:pointer;margin-bottom:10px;">
          Simpan &amp; Tes Koneksi
        </button>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
          <button id="qp-pin-now" style="padding:8px;border-radius:6px;border:1px solid #263d52;background:#112233;color:#e2e8f0;font-size:12px;cursor:pointer;">
            📌 Pin <span id="qp-cur-sym-a"></span>
          </button>
          <button id="qp-send-now" style="padding:8px;border-radius:6px;border:1px solid #0ea5e9;background:#0c2d48;color:#7dd3fc;font-size:12px;cursor:pointer;">
            📤 Kirim ke TG
          </button>
        </div>

        <div id="qp-status" style="font-size:11px;color:#94a3b8;min-height:18px;margin-bottom:8px;"></div>
        <div id="qp-stats-box" style="font-size:11px;background:#070d14;border:1px solid #1e3346;border-radius:6px;padding:8px;margin-bottom:8px;display:none;"></div>
        <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Pinned Watchlist 24/7 di Bot GAS:</div>
        <div id="qp-pinned-list" style="display:flex;flex-wrap:wrap;gap:6px;font-size:11px;"></div>
      </div>`;
    document.body.appendChild(modal);

    const statusEl = modal.querySelector('#qp-status');
    const statsEl = modal.querySelector('#qp-stats-box');
    const pinEl = modal.querySelector('#qp-pinned-list');

    async function refreshPanel() {
      const sym = getActiveSymbol();
      modal.querySelector('#qp-cur-sym-a').textContent = sym;
      const cfg = loadCfg();
      if (!cfg.gasUrl || !cfg.bridgeKey) return;
      try {
        const [wl, st] = await Promise.all([
          gasGet({ action: 'watchlist' }),
          gasGet({ action: 'stats' })
        ]);
        pinEl.innerHTML = '';
        if (wl.ok && Array.isArray(wl.pinned) && wl.pinned.length) {
          wl.pinned.forEach((it) => {
            const chip = document.createElement('span');
            chip.style.cssText = 'background:#172a3a;border:1px solid #2b4b63;border-radius:999px;padding:3px 8px;display:inline-flex;gap:5px;align-items:center;';
            chip.innerHTML = `<span>${it.symbol}</span><button data-sym="${it.symbol}" style="background:none;border:none;color:#f87171;cursor:pointer;padding:0;font-size:11px;">✕</button>`;
            chip.querySelector('button').onclick = async () => {
              await gasPost({ action: 'unpin_symbol', symbol: it.symbol });
              refreshPanel();
            };
            pinEl.appendChild(chip);
          });
        } else {
          pinEl.innerHTML = '<span style="color:#64748b;">Belum ada altcoin yang di-pin (4 core tetap aktif 24/7).</span>';
        }
        if (st.ok && st.stats && !st.stats.error) {
          statsEl.style.display = 'block';
          statsEl.innerHTML = `📊 Win Rate: <b>${st.stats.winRate}</b> • Total: ${st.stats.totalSignals} • R: <b>${st.stats.totalR}</b> • PnL: <b>${st.stats.netPnl}</b>` +
            (st.stats.sheetUrl ? ` — <a href="${st.stats.sheetUrl}" target="_blank" style="color:#00d4aa;">Sheets</a>` : '');
        }
      } catch (e) {
        statusEl.textContent = '❌ Gagal sync: ' + e.message;
      }
    }

    pill.onclick = () => {
      const cfg = loadCfg();
      modal.querySelector('#qp-gas-url').value = cfg.gasUrl;
      modal.querySelector('#qp-gas-key').value = cfg.bridgeKey;
      modal.querySelector('#qp-autopin').checked = cfg.autoPinOnOpen;
      modal.querySelector('#qp-autospike').checked = cfg.autoSpikeAlert;
      modal.querySelector('#qp-spikepct').value = cfg.spikeThresholdPct;
      modal.style.display = 'flex';
      refreshPanel();
    };
    modal.querySelector('#qp-close-modal').onclick = () => { modal.style.display = 'none'; };

    modal.querySelector('#qp-save-btn').onclick = async () => {
      const cfg = {
        gasUrl: modal.querySelector('#qp-gas-url').value.trim(),
        bridgeKey: modal.querySelector('#qp-gas-key').value.trim(),
        autoPinOnOpen: modal.querySelector('#qp-autopin').checked,
        autoSpikeAlert: modal.querySelector('#qp-autospike').checked,
        spikeThresholdPct: parseFloat(modal.querySelector('#qp-spikepct').value) || 1.5
      };
      saveCfg(cfg);
      statusEl.textContent = '⏳ Mengecek koneksi ke GAS...';
      try {
        const res = await gasGet({ action: 'watchlist' });
        statusEl.textContent = res.ok ? '✅ Terhubung ke Bot Alert Telegram & GAS!' : '❌ ' + (res.error || 'Key ditolak');
        if (res.ok) refreshPanel();
      } catch (e) {
        statusEl.textContent = '❌ Error koneksi: ' + e.message;
      }
    };

    modal.querySelector('#qp-pin-now').onclick = async () => {
      const sym = getActiveSymbol();
      statusEl.textContent = '⏳ Mem-pin ' + sym + '...';
      try {
        const res = await gasPost({ action: 'pin_symbol', symbol: sym });
        statusEl.textContent = res.ok ? '✅ ' + sym + ' aktif dipantau 24/7 di Bot GAS!' : '❌ ' + res.error;
        if (res.ok) refreshPanel();
      } catch (e) {
        statusEl.textContent = '❌ ' + e.message;
      }
    };

    modal.querySelector('#qp-send-now').onclick = async () => {
      const sig = extractVisibleSignal();
      statusEl.textContent = '⏳ Mengirim alert ' + sig.symbol + ' ke Telegram...';
      try {
        const res = await gasPost(Object.assign({ action: 'send_alert' }, sig));
        statusEl.textContent = res.ok ? '✅ Alert ' + sig.symbol + ' terkirim ke Telegram!' : '❌ ' + res.error;
      } catch (e) {
        statusEl.textContent = '❌ ' + e.message;
      }
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    applyDeepLink();
    injectUI();
    startLiveMonitor();
  });
})();