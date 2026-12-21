// Deep diagnostic: capture navigation lifecycle + resource timing for the live site.
// Usage: node scratch/cdp_deep.mjs
const BASE = `http://127.0.0.1:${(process.env.CDP_PORT || '9222').trim()}`;
const SITE = 'https://www.labelflow.my.id/';
const ASSET = 'https://www.labelflow.my.id/assets/index-b-I4cmYe.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => { console.log('HARD_TIMEOUT'); process.exit(2); }, 150000);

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

const DEEP = `(() => {
  const root = document.getElementById('root');
  const res = performance.getEntriesByType('resource').map(r => ({
    n: String(r.name).split('/').pop().slice(0, 44),
    dur: Math.round(r.duration),
    ts: r.transferSize,
    enc: r.encodedBodySize,
    dec: r.decodedBodySize,
    end: Math.round(r.responseEnd)
  }));
  return JSON.stringify({
    href: location.href,
    ready: document.readyState,
    htmlLen: document.documentElement.outerHTML.length,
    head: document.documentElement.outerHTML.slice(0, 260),
    rootExists: !!root,
    rootKids: root ? root.children.length : -1,
    rootLen: root ? root.innerHTML.length : -1,
    scripts: Array.from(document.scripts).map(s => s.src || ('inline:' + (s.textContent || '').length)),
    res
  });
})()`;

function summarize(events) {
    const out = [];
    for (const e of events) {
        if (e.method === 'Page.frameNavigated' && e.params.frame.parentId === undefined) {
            out.push('frameNavigated ' + e.params.frame.url);
        } else if (e.method === 'Page.domContentEventFired') {
            out.push('domContentEventFired');
        } else if (e.method === 'Page.loadEventFired') {
            out.push('loadEventFired');
        } else if (e.method === 'Network.loadingFailed') {
            out.push('loadingFailed ' + e.params.type + ' ' + (e.params.errorText || '') + ' canceled=' + e.params.canceled);
        } else if (e.method === 'Network.responseReceived') {
            const r = e.params.response;
            out.push('response ' + r.status + ' ' + e.params.type + ' ' + String(r.url).split('/').pop().slice(0, 44));
        } else if (e.method === 'Network.loadingFinished') {
            out.push('finished ' + e.params.encodedDataLength + 'B');
        }
    }
    return out;
}

(async () => {
    const t = await target();
    const c = client(t.webSocketDebuggerUrl);
    await c.ready;
    await c.send('Page.enable');
    await c.send('Network.enable');
    await c.send('Runtime.enable');

    // Phase 1: the site itself.
    c.events.length = 0;
    try {
        await c.send('Page.navigate', { url: SITE }, 6000);
        console.log('NAV_SITE ok');
    } catch (e) {
        console.log('NAV_SITE ' + e.message);
    }
    await sleep(20000);
    try {
        const r = await c.send('Runtime.evaluate', { expression: DEEP, returnByValue: true }, 15000);
        console.log('SITE_STATE ' + r.result.value);
    } catch (e) {
        console.log('SITE_STATE_ERR ' + e.message);
    }
    console.log('--- SITE EVENTS ---');
    for (const line of summarize(c.events)) console.log('  ' + line);

    // Phase 2: the asset as a top level document.
    c.events.length = 0;
    try {
        await c.send('Page.navigate', { url: ASSET }, 6000);
        console.log('NAV_ASSET ok');
    } catch (e) {
        console.log('NAV_ASSET ' + e.message);
    }
    await sleep(12000);
    try {
        const r = await c.send('Runtime.evaluate', {
            expression: `JSON.stringify({href: location.href, ready: document.readyState, bodyLen: (document.body ? document.body.innerText.length : -1)})`,
            returnByValue: true,
        }, 15000);
        console.log('ASSET_STATE ' + r.result.value);
    } catch (e) {
        console.log('ASSET_STATE_ERR ' + e.message);
    }
    console.log('--- ASSET EVENTS ---');
    for (const line of summarize(c.events)) console.log('  ' + line);

    process.exit(0);
})().catch((e) => { console.log('DRIVER_ERROR ' + e.message); process.exit(1); });
