// Find which subresource never finishes loading on the live site.
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const URL_TARGET = 'https://www.labelflow.my.id/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('HARD_TIMEOUT'); process.exit(2); }, 100000);

async function target() {
    const res = await fetch(`${BASE}/json`);
    const list = await res.json();
    return list.find((t) => t.type === 'page');
}

function client(wsUrl) {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const listeners = [];
    ws.addEventListener('message', (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) {
            const p = pending.get(m.id);
            pending.delete(m.id);
            m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
        } else if (m.method) {
            for (const fn of listeners) fn(m);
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
    return { ready, send, on: (fn) => listeners.push(fn), ws };
}

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;

    const started = new Map();   // requestId -> {url, type, ts}
    const finished = new Set();
    const failed = [];
    const responses = [];

    c.on((m) => {
        if (m.method === 'Network.requestWillBeSent') {
            started.set(m.params.requestId, {
                url: m.params.request.url,
                type: m.params.type,
                ts: m.params.timestamp,
            });
        }
        if (m.method === 'Network.loadingFinished') finished.add(m.params.requestId);
        if (m.method === 'Network.loadingFailed') {
            const s = started.get(m.params.requestId);
            failed.push(`${m.params.errorText} ${m.params.blockedReason || ''} ${s ? s.url.slice(0, 140) : m.params.requestId}`);
        }
        if (m.method === 'Network.responseReceived') {
            responses.push(`${m.params.response.status} ${m.params.type} ${m.params.response.url.slice(0, 140)}`);
        }
    });

    await c.send('Network.enable');
    await c.send('Page.enable');
    // Navigate without waiting for the load event: the page may never finish loading.
    try {
        await c.send('Page.navigate', { url: URL_TARGET }, 5000);
    } catch (e) {
        console.log('NAVIGATE_NOTE ' + e.message);
    }
    await sleep(25000);

    const state = await c.send('Runtime.evaluate', {
        expression: `JSON.stringify({ ready: document.readyState, rootLen: (document.getElementById('root')||{}).innerHTML ? document.getElementById('root').innerHTML.length : -1 })`,
        returnByValue: true,
    }, 6000);
    console.log('STATE ' + state.result.value);

    console.log('=== STILL PENDING (' + (started.size - finished.size) + ') ===');
    for (const [rid, s] of started) {
        if (!finished.has(rid)) {
            console.log(`PENDING type=${s.type} ${s.url.slice(0, 160)}`);
        }
    }

    console.log('=== FAILED (' + failed.length + ') ===');
    console.log(failed.slice(0, 20).join('\n'));

    console.log('=== RESPONSES (' + responses.length + ') ===');
    console.log(responses.slice(0, 40).join('\n'));

    c.ws.close();
    process.exit(0);
})().catch((e) => { console.log('PROBE_ERROR ' + (e && e.message)); process.exit(1); });
