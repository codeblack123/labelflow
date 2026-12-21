// Verify a URL actually boots React: #root must get children and the boot
// fallback must stay hidden.
// Usage: node scratch/cdp_verify.mjs <url>
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const TARGET_URL = process.argv[2] || 'http://localhost:4180/';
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
    const events = [];
    ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) {
            const p = pending.get(m.id);
            pending.delete(m.id);
            m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
            return;
        }
        if (m.method) events.push(m);
    });
    const ready = new Promise((res, rej) => {
        ws.addEventListener('open', res);
        ws.addEventListener('error', rej);
    });
    const send = (method, params = {}, ms = 15000) =>
        new Promise((resolve, reject) => {
            const mid = ++id;
            const t = setTimeout(() => { pending.delete(mid); reject(new Error('TIMEOUT ' + method)); }, ms);
            pending.set(mid, {
                resolve: (v) => { clearTimeout(t); resolve(v); },
                reject: (e) => { clearTimeout(t); reject(e); },
            });
            ws.send(JSON.stringify({ id: mid, method, params }));
        });
    return { ready, send, ws, events };
}

const STATE = `(() => {
  const root = document.getElementById('root');
  const fb = document.getElementById('boot-fallback');
  return JSON.stringify({
    href: location.href,
    ready: document.readyState,
    rootKids: root ? root.children.length : -1,
    rootLen: root ? root.innerHTML.length : -1,
    fallbackVisible: fb ? fb.classList.contains('is-visible') : null,
    fallbackText: fb ? (fb.innerText || '').replace(/\\s+/g, ' ').slice(0, 120) : null,
    bodyText: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').slice(0, 200)
  });
})()`;

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Page.enable');
    await c.send('Network.enable');
    await c.send('Runtime.enable');

    c.events.length = 0;
    try {
        await c.send('Page.navigate', { url: TARGET_URL }, 8000);
        console.log('NAV ok ' + TARGET_URL);
    } catch (e) {
        console.log('NAV ' + e.message);
    }

    for (let i = 1; i <= 6; i++) {
        await sleep(4000);
        try {
            const r = await c.send('Runtime.evaluate', { expression: STATE, returnByValue: true }, 12000);
            console.log('T+' + (i * 4) + 's ' + r.result.value);
        } catch (e) {
            console.log('T+' + (i * 4) + 's ERR ' + e.message);
        }
    }

    const failed = c.events
        .filter((e) => e.method === 'Network.loadingFailed')
        .map((e) => e.params.type + ' ' + (e.params.errorText || '') + ' canceled=' + e.params.canceled);
    console.log('FAILED_REQUESTS ' + JSON.stringify(failed));

    const pending = new Set();
    for (const e of c.events) {
        if (e.method === 'Network.requestWillBeSent') pending.add(e.params.requestId);
        if (e.method === 'Network.loadingFinished' || e.method === 'Network.loadingFailed') pending.delete(e.params.requestId);
    }
    console.log('STILL_PENDING ' + pending.size);

    process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
