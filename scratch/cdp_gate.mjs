// Measured evidence for the antislop Delivery Gate on the landing page.
// Checks: text contrast (R-25), mobile overflow (R-03), focusable order (R-32),
// dead controls and unlabeled images (R-26, R-39), and document landmarks (R-39).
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
      txt: (el.textContent || '').trim().slice(0, 46),
      tag: el.tagName.toLowerCase(),
    });
  }
  const fails = out.filter((o) => o.r < o.need);
  return JSON.stringify({
    measured: out.length,
    fails: fails.length,
    worst: out.sort((a, b) => a.r - b.r).slice(0, 6),
    failList: fails.slice(0, 10),
  });
})()`;

const AUDIT = `(() => {
  const vw = document.documentElement.clientWidth;
  const overflow = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 1 || r.left < -1) {
      overflow.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 40), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }
  const focusables = Array.from(document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'))
    .filter((el) => el.getBoundingClientRect().width > 0)
    .map((el) => (el.tagName.toLowerCase() + ':' + ((el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 28))));
  const deadLinks = Array.from(document.querySelectorAll('a')).filter((a) => {
    const h = a.getAttribute('href');
    if (!h || h === '#' || h.startsWith('javascript:')) return true;
    if (h.startsWith('#') && h.length > 1) return !document.getElementById(h.slice(1));
    return false;
  }).map((a) => (a.textContent || '').trim().slice(0, 24));
  const imgsNoAlt = Array.from(document.images).filter((i) => !i.hasAttribute('alt')).length;
  const btnNoName = Array.from(document.querySelectorAll('button')).filter((b) => {
    const n = (b.getAttribute('aria-label') || b.textContent || '').trim();
    return n.length === 0;
  }).length;
  return JSON.stringify({
    viewport: vw,
    scrollWidth: document.documentElement.scrollWidth,
    hOverflow: overflow.length,
    overflowSample: overflow.slice(0, 6),
    focusableCount: focusables.length,
    focusableSample: focusables.slice(0, 10),
    deadLinks: deadLinks.length,
    deadLinksSample: deadLinks.slice(0, 6),
    imgsNoAlt, btnNoName,
    lang: document.documentElement.lang,
    title: document.title,
    h1Count: document.querySelectorAll('h1').length,
    hasMain: !!document.querySelector('main'),
    hasHeader: !!document.querySelector('header'),
    hasFooter: !!document.querySelector('footer'),
    hasNav: !!document.querySelector('nav'),
  });
})()`;

// Reads the focus ring on whatever element currently owns focus. This must be
// driven by real key events: a programmatic .focus() does not set :focus-visible,
// so it would report a false negative even when the ring is defined.
const ACTIVE_FOCUS = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return JSON.stringify({ tag: 'none' });
  const cs = getComputedStyle(el);
  const hasOutline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
  const hasShadow = !!cs.boxShadow && cs.boxShadow !== 'none';
  return JSON.stringify({
    tag: el.tagName.toLowerCase(),
    txt: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24),
    outline: hasOutline, shadow: hasShadow,
    ring: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor,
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

  // Start from a clean origin so a leftover session cannot change the view
  // under test. Without this the measurement describes the app, not the
  // landing page.
  try { await c.send('Page.navigate', { url: TARGET }, 10000); } catch (e) { console.log('NAV0 ' + e.message); }
  await sleep(3000);
  await c.send('Storage.clearDataForOrigin', { origin: new URL(TARGET).origin, storageTypes: 'local_storage,session_storage' });

  // Desktop pass.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  try { await c.send('Page.navigate', { url: TARGET }, 10000); } catch (e) { console.log('NAV ' + e.message); }
  await sleep(9000);
  console.log('VIEW ' + (await evalJs(`JSON.stringify({
      onLanding: !!document.querySelector('nav[aria-label="Navigasi utama"]'),
      hasAppHeader: !!document.querySelector('header.sticky'),
      fallbackVisible: !!document.querySelector('#boot-fallback.is-visible'),
      bootFallbackInDom: !!document.getElementById('boot-fallback'),
    })`)));

  console.log('DESKTOP_CONTRAST ' + (await evalJs(CONTRAST)));
  console.log('DESKTOP_AUDIT ' + (await evalJs(AUDIT)));
  // Real Tab presses: :focus-visible only matches keyboard intent.
  await evalJs(`(() => { document.body.setAttribute('tabindex', '-1'); document.body.focus(); return 1; })()`);
  const focusReport = [];
  for (let i = 0; i < 6; i++) {
    await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, key: 'Tab', code: 'Tab' });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, key: 'Tab', code: 'Tab' });
    await sleep(120);
    focusReport.push(JSON.parse(await evalJs(ACTIVE_FOCUS)));
  }
  console.log('FOCUS ' + JSON.stringify(focusReport));
  console.log('FOCUS_SUMMARY ' + JSON.stringify({
    probed: focusReport.length,
    visible: focusReport.filter((r) => r.outline || r.shadow).length,
  }));
  console.log('MOTION ' + (await evalJs(`JSON.stringify({
    reducedMotionHonored: Array.from(document.styleSheets).some((s) => {
      try { return Array.from(s.cssRules || []).some((r) => (r.conditionText || '').includes('prefers-reduced-motion')); }
      catch (e) { return false; }
    }),
    reducedMotionEmulated: matchMedia('(prefers-reduced-motion: reduce)').matches
  })`)));

  // Mobile pass.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(2500);
  console.log('MOBILE_AUDIT ' + (await evalJs(AUDIT)));
  console.log('MOBILE_CONTRAST ' + (await evalJs(CONTRAST)));

  // Tap target check on mobile.
  console.log('TAP ' + (await evalJs(`(() => {
      const small = [];
      for (const el of document.querySelectorAll('a[href],button')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.width < 44 || r.height < 44) small.push({ tag: el.tagName.toLowerCase(), w: Math.round(r.width), h: Math.round(r.height), txt: (el.textContent || '').trim().slice(0, 20) });
      }
      return JSON.stringify({ under44: small.length, sample: small.slice(0, 8) });
    })()`)));

  process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
