// Minimal probe: is the renderer main thread responsive? Optionally inject a session first.
// Usage: node scratch/cdp_probe.mjs [inject]
const BASE = `http://127.0.0.1:${process.env.CDP_PORT || 9222}`;
const INJECT = process.argv.includes('inject');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('PROBE_HARD_TIMEOUT'); process.exit(2); }, 60000);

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

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;

    // Probe 1: is the renderer responsive right now?
    try {
        const r = await c.send('Runtime.evaluate', {
            expression: `JSON.stringify({ href: location.href, ready: document.readyState, rootLen: (document.getElementById('root')||{}).innerHTML ? document.getElementById('root').innerHTML.length : -1, hasSession: !!localStorage.getItem('user_session') })`,
            returnByValue: true,
        }, 8000);
        console.log('PROBE1_OK ' + r.result.value);
    } catch (e) {
        console.log('PROBE1_FAIL ' + e.message);
        process.exit(3);
    }

    if (!INJECT) { c.ws.close(); process.exit(0); }

    // Inject session, then navigate fresh.
    const today = new Date().toLocaleDateString('sv-SE');
    const session = { username: 'developer', role: 'developer', full_name: 'CDP Test', loginDate: today, tenant_id: 'cdp-test' };
    const inj = await c.send('Runtime.evaluate', {
        expression: `(() => { localStorage.setItem('user_session', ${JSON.stringify(JSON.stringify(session))}); return localStorage.getItem('user_session'); })()`,
        returnByValue: true,
    }, 8000);
    console.log('INJECTED ' + inj.result.value);

    await c.send('Page.navigate', { url: 'https://www.labelflow.my.id/' }, 10000);
    console.log('NAVIGATED');

    for (let i = 1; i <= 6; i++) {
        await sleep(5000);
        try {
            const r = await c.send('Runtime.evaluate', {
                expression: `JSON.stringify({ t: ${i * 5}, ready: document.readyState, rootLen: (document.getElementById('root')||{}).innerHTML ? document.getElementById('root').innerHTML.length : -1, text: (document.body.innerText||'').slice(0,120) })`,
                returnByValue: true,
            }, 6000);
            console.log(`PROBE_AFTER_${i * 5}s_OK ` + r.result.value);
        } catch (e) {
            console.log(`PROBE_AFTER_${i * 5}s_FAIL ` + e.message);
        }
    }

    c.ws.close();
    process.exit(0);
})().catch((e) => { console.log('PROBE_ERROR ' + (e && e.message)); process.exit(1); });
