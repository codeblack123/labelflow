// Reliability test: load a URL N times, count how many reach readyState=complete
// with a non-empty #root. Detects intermittent stalls.
// Usage: node scratch/cdp_reliability.mjs <url> <runs>
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const TARGET = process.argv[2] || 'http://localhost:4173/';
const RUNS = Number(process.argv[3] || 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('HARD_TIMEOUT'); process.exit(2); }, 240000);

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
  return JSON.stringify({
    ready: document.readyState,
    rootLen: root ? root.innerHTML.length : -1
  });
})()`;

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Page.enable');
    await c.send('Network.enable');
    await c.send('Runtime.enable');
    // Force real network transfers so a cached bundle cannot mask a stall.
    await c.send('Network.setCacheDisabled', { cacheDisabled: true });

    let ok = 0;
    const rows = [];
    for (let i = 1; i <= RUNS; i++) {
        c.events.length = 0;
        try {
            await c.send('Page.navigate', { url: TARGET + (TARGET.includes('?') ? '&' : '?') + 'r=' + i }, 8000);
        } catch (e) {
            rows.push(`run ${i}: NAV ${e.message}`);
            continue;
        }
        await sleep(9000);
        let st = { ready: '?', rootLen: -1 };
        try {
            const r = await c.send('Runtime.evaluate', { expression: STATE, returnByValue: true }, 12000);
            st = JSON.parse(r.result.value);
        } catch (e) {
            st = { ready: 'EVAL_TIMEOUT', rootLen: -1 };
        }
        const pingFail = c.events.some((e) => e.method === 'Network.loadingFailed' && String(e.params.errorText || '').includes('PING_FAILED'));
        const good = st.ready === 'complete' && st.rootLen > 0;
        if (good) ok++;
        rows.push(`run ${i}: ready=${st.ready} rootLen=${st.rootLen} pingFailed=${pingFail} => ${good ? 'OK' : 'FAIL'}`);
    }
    rows.forEach((r) => console.log(r));
    console.log(`RESULT ${ok}/${RUNS} OK for ${TARGET}`);
    process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
