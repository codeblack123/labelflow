// Probe: navigate to the live site, sample renderer responsiveness over time.
// Usage: node scratch/cdp_nav.mjs [inject]
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const INJECT = process.argv.includes('inject');
const URL_TARGET = 'https://www.labelflow.my.id/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('HARD_TIMEOUT'); process.exit(2); }, 110000);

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
    const send = (method, params = {}, ms = 8000) =>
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

const SAMPLE = `(() => {
  const root = document.getElementById('root');
  const txt = (document.body && document.body.innerText) || '';
  return JSON.stringify({
    href: location.href,
    ready: document.readyState,
    rootKids: root ? root.children.length : -1,
    rootLen: root ? root.innerHTML.length : -1,
    txtLen: txt.length,
    txt: txt.slice(0, 160).replace(/\\s+/g, ' '),
    session: !!localStorage.getItem('user_session')
  });
})()`;

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;

    if (INJECT) {
        // Load origin first so localStorage is writable.
        await c.send('Page.navigate', { url: URL_TARGET }, 10000);
        await sleep(6000);
        const today = new Date().toLocaleDateString('sv-SE');
        const session = { username: 'developer', role: 'developer', full_name: 'CDP Test', loginDate: today, tenant_id: 'cdp-test' };
        const inj = await c.send('Runtime.evaluate', {
            expression: `(() => { localStorage.setItem('user_session', ${JSON.stringify(JSON.stringify(session))}); return localStorage.getItem('user_session'); })()`,
            returnByValue: true,
        }, 8000);
        console.log('INJECTED ' + inj.result.value);
    }

    await c.send('Page.navigate', { url: URL_TARGET }, 10000);
    console.log('NAVIGATED ' + (INJECT ? '(with session)' : '(no session)'));

    for (let i = 1; i <= 8; i++) {
        await sleep(4000);
        try {
            const r = await c.send('Runtime.evaluate', { expression: SAMPLE, returnByValue: true }, 6000);
            console.log(`T+${i * 4}s OK ${r.result.value}`);
        } catch (e) {
            console.log(`T+${i * 4}s BLOCKED ${e.message}`);
        }
    }

    c.ws.close();
    process.exit(0);
})().catch((e) => { console.log('PROBE_ERROR ' + (e && e.message)); process.exit(1); });
