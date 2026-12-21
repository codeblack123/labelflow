// Second gate pass: login view and dark mode, since both were edited.
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const TARGET = process.argv[2] || 'http://localhost:4190/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('HARD_TIMEOUT'); process.exit(2); }, 180000);

async function target() {
    const res = await fetch(`${BASE}/json`);
    const list = await res.json();
    return list.find((t) => t.type === 'page');
}

function client(wsUrl) {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) {
            const p = pending.get(m.id);
            pending.delete(m.id);
            m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
        }
    });
    const ready = new Promise((res, rej) => {
        ws.addEventListener('open', res);
        ws.addEventListener('error', rej);
    });
    const send = (method, params = {}, ms = 20000) =>
        new Promise((resolve, reject) => {
            const mid = ++id;
            const t = setTimeout(() => { pending.delete(mid); reject(new Error('TIMEOUT ' + method)); }, ms);
            pending.set(mid, {
                resolve: (v) => { clearTimeout(t); resolve(v); },
                reject: (e) => { clearTimeout(t); reject(e); },
            });
            ws.send(JSON.stringify({ id: mid, method, params }));
        });
    return { ready, send, ws };
}

const CONTRAST = `(() => {
  const parse = (c) => {
    const m = c.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(/[,\\s/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const bgOf = (el) => {
    let n = el;
    while (n && n !== document.documentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.95) return c;
      n = n.parentElement;
    }
    const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
    return bodyBg && bodyBg.a > 0.95 ? bodyBg : { r: 255, g: 255, b: 255, a: 1 };
  };
  const ratio = (a, b) => {
    const [h, l] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (h + 0.05) / (l + 0.05);
  };
  const out = [];
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,a,li,button,label,dt,dd,td,th,small,strong')) {
    const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (!own) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const fgRaw = parse(cs.color);
    if (!fgRaw) continue;
    const bg = bgOf(el);
    const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;
    const size = parseFloat(cs.fontSize);
    const bold = Number(cs.fontWeight) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const need = large ? 3 : 4.5;
    const r = ratio(fg, bg);
    out.push({
      r: Math.round(r * 100) / 100, need, size: Math.round(size * 10) / 10,
      txt: (el.textContent || '').trim().slice(0, 44),
      tag: el.tagName.toLowerCase(),
    });
  }
  const fails = out.filter((o) => o.r < o.need);
  return JSON.stringify({ measured: out.length, fails: fails.length, worst: out.sort((a, b) => a.r - b.r).slice(0, 5), failList: fails.slice(0, 8) });
})()`;

const AUDIT = `(() => {
  const vw = document.documentElement.clientWidth;
  const overflow = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 1 || r.left < -1) overflow.push({ tag: el.tagName.toLowerCase(), left: Math.round(r.left), right: Math.round(r.right) });
  }
  const dead = Array.from(document.querySelectorAll('a')).filter((a) => {
    const h = a.getAttribute('href');
    if (!h || h === '#' || h.startsWith('javascript:')) return true;
    if (h.startsWith('#') && h.length > 1) return !document.getElementById(h.slice(1));
    return false;
  }).map((a) => (a.textContent || '').trim().slice(0, 22));
  return JSON.stringify({
    viewport: vw, hOverflow: overflow.length, overflowSample: overflow.slice(0, 5),
    deadLinks: dead.length, deadLinksSample: dead,
    imgsNoAlt: Array.from(document.images).filter((i) => !i.hasAttribute('alt')).length,
    btnNoName: Array.from(document.querySelectorAll('button')).filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim()).length,
    h1Count: document.querySelectorAll('h1').length,
    hasMain: !!document.querySelector('main'),
  });
})()`;

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Page.enable');
    await c.send('Runtime.enable');

    const evalJs = async (expr) => {
        const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true });
        return r.result.value;
    };

    try { await c.send('Page.navigate', { url: TARGET }, 10000); } catch (e) { console.log('NAV0 ' + e.message); }
    await sleep(2500);
    await c.send('Storage.clearDataForOrigin', { origin: new URL(TARGET).origin, storageTypes: 'local_storage,session_storage' });
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    try { await c.send('Page.navigate', { url: TARGET }, 10000); } catch (e) { console.log('NAV ' + e.message); }
    await sleep(9000);

    // Login view: click the header "Masuk" control.
    const clicked = await evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Masuk');
      if (!btn) return 'not-found';
      btn.click();
      return 'clicked';
    })()`);
    await sleep(3500);
    console.log('LOGIN_CLICK ' + clicked);
    console.log('LOGIN_VIEW ' + (await evalJs(`JSON.stringify({
      hasPassword: !!document.querySelector('input[type="password"]'),
      hasMain: !!document.querySelector('main'),
      h1Count: document.querySelectorAll('h1').length,
      title: document.title,
    })`)));
    console.log('LOGIN_CONTRAST ' + (await evalJs(CONTRAST)));
    console.log('LOGIN_AUDIT ' + (await evalJs(AUDIT)));

    // Back to landing, then dark mode.
    try { await c.send('Page.navigate', { url: TARGET }, 10000); } catch (e) { console.log('NAV2 ' + e.message); }
    await sleep(8000);
    const toggled = await evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => /tema/i.test(b.getAttribute('aria-label') || ''));
      if (!btn) return 'not-found';
      const before = document.documentElement.className;
      btn.click();
      return JSON.stringify({ before, after: document.documentElement.className });
    })()`);
    await sleep(1200);
    console.log('DARK_TOGGLE ' + toggled);
    console.log('DARK_CONTRAST ' + (await evalJs(CONTRAST)));
    console.log('DARK_AUDIT ' + (await evalJs(AUDIT)));

    // Boot fallback must still render its title now that the h1 became a styled p.
    console.log('BOOT_FALLBACK ' + (await evalJs(`(() => {
      const el = document.getElementById('boot-fallback');
      if (!el) return JSON.stringify({ present: false });
      el.classList.add('is-visible');
      const title = el.querySelector('.boot-title');
      const cs = title ? getComputedStyle(title) : null;
      const rect = title ? title.getBoundingClientRect() : null;
      const out = {
        present: true,
        titleFound: !!title,
        display: cs ? cs.display : null,
        fontSize: cs ? cs.fontSize : null,
        fontWeight: cs ? cs.fontWeight : null,
        width: rect ? Math.round(rect.width) : 0,
        height: rect ? Math.round(rect.height) : 0,
        text: title ? title.textContent.trim() : null,
      };
      el.classList.remove('is-visible');
      return JSON.stringify(out);
    })()`)));

    process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
