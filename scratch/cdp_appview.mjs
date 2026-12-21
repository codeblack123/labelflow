// Verify the logged-in app view renders on a given URL.
// Usage: node scratch/cdp_appview.mjs <url>
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const TARGET = process.argv[2] || 'http://localhost:4190/';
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
  const txt = (document.body && document.body.innerText) || '';
  return JSON.stringify({
    href: location.href,
    ready: document.readyState,
    rootKids: root ? root.children.length : -1,
    rootLen: root ? root.innerHTML.length : -1,
    txtLen: txt.length,
    txt: txt.slice(0, 240).replace(/\\s+/g, ' '),
    fallbackVisible: !!(document.getElementById('boot-fallback') || {}).classList &&
      document.getElementById('boot-fallback').classList.contains('is-visible')
  });
})()`;

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Page.enable');
    await c.send('Network.enable');
    await c.send('Runtime.enable');

    // Load origin first so localStorage is writable.
    try { await c.send('Page.navigate', { url: TARGET }, 8000); } catch (e) { console.log('NAV1 ' + e.message); }
    await sleep(6000);

    const today = new Date().toLocaleDateString('sv-SE');
    const session = { username: 'developer', role: 'developer', full_name: 'CDP Test', loginDate: today, tenant_id: 'cdp-test' };
    try {
        const inj = await c.send('Runtime.evaluate', {
            expression: `(() => { localStorage.setItem('user_session', ${JSON.stringify(JSON.stringify(session))}); return 'ok'; })()`,
            returnByValue: true,
        }, 8000);
        console.log('INJECTED ' + inj.result.value);
    } catch (e) {
        console.log('INJECT_ERR ' + e.message);
    }

    try { await c.send('Page.navigate', { url: TARGET }, 8000); } catch (e) { console.log('NAV2 ' + e.message); }
    await sleep(14000);

    try {
        const r = await c.send('Runtime.evaluate', { expression: STATE, returnByValue: true }, 15000);
        console.log('APP_STATE ' + r.result.value);
    } catch (e) {
        console.log('APP_STATE_ERR ' + e.message);
    }

    const fails = [];
    for (const e of c.events) {
        if (e.method === 'Network.loadingFailed') {
            fails.push(e.params.type + ' ' + (e.params.errorText || ''));
        }
    }
    console.log('FAILED_REQUESTS ' + fails.length);
    fails.slice(0, 8).forEach((f) => console.log('  ' + f));
    process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
