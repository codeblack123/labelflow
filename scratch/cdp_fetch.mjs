// Compare: fetch the site's own 2MB bundle vs a large asset from another origin.
// Runs inside the already-loaded page so the main thread is responsive.
// Usage: node scratch/cdp_fetch.mjs
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const SITE = 'https://www.labelflow.my.id/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('HARD_TIMEOUT'); process.exit(2); }, 120000);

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

const TEST = `(async () => {
  const out = {};
  async function probe(name, url) {
    const t0 = performance.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      const buf = await r.arrayBuffer();
      clearTimeout(timer);
      out[name] = { ok: true, status: r.status, bytes: buf.byteLength, ms: Math.round(performance.now() - t0) };
    } catch (e) {
      out[name] = { ok: false, err: String(e && e.name) + ':' + String(e && e.message).slice(0, 90), ms: Math.round(performance.now() - t0) };
    }
  }
  await probe('own_bundle', '/assets/index-b-I4cmYe.js');
  await probe('own_bundle_again', '/assets/index-b-I4cmYe.js');
  await probe('control_jsdelivr', 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
  await probe('control_unpkg', 'https://unpkg.com/react-dom@19.2.3/cjs/react-dom.development.js');
  return JSON.stringify(out);
})()`;

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Page.enable');
    await c.send('Runtime.enable');

    try {
        await c.send('Page.navigate', { url: SITE }, 6000);
    } catch (e) {
        console.log('NAV_NOTE ' + e.message);
    }
    await sleep(8000);

    try {
        const r = await c.send('Runtime.evaluate', {
            expression: TEST,
            awaitPromise: true,
            returnByValue: true,
        }, 110000);
        console.log('FETCH_RESULT ' + r.result.value);
    } catch (e) {
        console.log('FETCH_ERR ' + e.message);
    }
    process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
