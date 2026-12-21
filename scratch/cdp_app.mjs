// Robust CDP driver: inject a session, load the app view, capture console + DOM + network.
// Hard timeouts everywhere so it can never hang.
const BASE = 'http://127.0.0.1:9222';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HARD_TIMEOUT = setTimeout(() => {
    console.log('=== HARD TIMEOUT: driver exceeded 75s ===');
    process.exit(2);
}, 75000);

async function getPageTarget() {
    for (let i = 0; i < 40; i++) {
        try {
            const res = await fetch(`${BASE}/json`);
            const list = await res.json();
            const page = list.find((t) => t.type === 'page');
            if (page && page.webSocketDebuggerUrl) return page;
        } catch { }
        await sleep(250);
    }
    throw new Error('No page target found');
}

function makeClient(wsUrl) {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const listeners = [];
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
        } else if (msg.method) {
            for (const fn of listeners) fn(msg);
        }
    });
    const ready = new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve);
        ws.addEventListener('error', reject);
    });
    const send = (method, params = {}, timeoutMs = 15000) =>
        new Promise((resolve, reject) => {
            const mid = ++id;
            const t = setTimeout(() => {
                pending.delete(mid);
                reject(new Error(`CDP timeout: ${method}`));
            }, timeoutMs);
            pending.set(mid, {
                resolve: (v) => { clearTimeout(t); resolve(v); },
                reject: (e) => { clearTimeout(t); reject(e); },
            });
            ws.send(JSON.stringify({ id: mid, method, params }));
        });
    return { ready, send, on: (fn) => listeners.push(fn), ws };
}

(async () => {
    const target = await getPageTarget();
    const client = makeClient(target.webSocketDebuggerUrl);
    await client.ready;

    const consoleLines = [];
    const exceptionLines = [];
    const failedRequests = [];

    client.on((msg) => {
        if (msg.method === 'Runtime.consoleAPICalled') {
            const args = (msg.params.args || [])
                .map((a) => (a.value !== undefined ? a.value : a.description || a.type))
                .join(' ');
            consoleLines.push(`[${msg.params.type}] ${args}`);
        }
        if (msg.method === 'Runtime.exceptionThrown') {
            const d = msg.params.exceptionDetails;
            exceptionLines.push(
                `${d.text} :: ${d.exception?.description || ''} @ ${d.url || ''}:${d.lineNumber}`
            );
        }
        if (msg.method === 'Log.entryAdded') {
            const e = msg.params.entry;
            if (e.level === 'error') consoleLines.push(`[log-error] ${e.text} ${e.url || ''}`);
        }
        if (msg.method === 'Network.loadingFailed') {
            failedRequests.push(`${msg.params.type} ${msg.params.errorText} blocked=${msg.params.blockedReason || '-'}`);
        }
        if (msg.method === 'Network.responseReceived') {
            const r = msg.params.response;
            if (r.status >= 400) failedRequests.push(`HTTP ${r.status} ${r.url.slice(0, 120)}`);
        }
    });

    await client.send('Runtime.enable');
    await client.send('Log.enable');
    await client.send('Page.enable');
    await client.send('Network.enable');

    // 1) Load origin so localStorage is writable for this origin.
    await client.send('Page.navigate', { url: 'https://www.labelflow.my.id/' });
    await sleep(7000);

    // 2) Inject a fake session (today) so viewState resolves to 'app'.
    const today = new Date().toLocaleDateString('sv-SE');
    const session = {
        username: 'developer',
        role: 'developer',
        full_name: 'CDP Test',
        loginDate: today,
        tenant_id: 'cdp-test',
    };
    const inject = await client.send('Runtime.evaluate', {
        expression: `(() => { try { localStorage.setItem('user_session', ${JSON.stringify(JSON.stringify(session))}); return 'set:' + localStorage.getItem('user_session'); } catch (e) { return 'ERR ' + e.message; } })()`,
        returnByValue: true,
    });
    console.log('=== INJECT ===');
    console.log(inject.result.value);

    // 3) Fresh navigate (not reload) into the app view.
    await client.send('Page.navigate', { url: 'https://www.labelflow.my.id/' });
    await sleep(15000);

    const dom = await client.send('Runtime.evaluate', {
        expression: `(() => {
      const root = document.getElementById('root');
      const bodyText = (document.body.innerText || '');
      return JSON.stringify({
        url: location.href,
        readyState: document.readyState,
        rootChildren: root ? root.children.length : -1,
        rootLen: root ? root.innerHTML.length : -1,
        bodyTextLen: bodyText.length,
        bodyText: bodyText.slice(0, 500),
        html: root ? root.innerHTML.slice(0, 800) : '',
        session: localStorage.getItem('user_session')
      });
    })()`,
        returnByValue: true,
    });

    console.log('=== DOM ===');
    console.log(dom.result.value);
    console.log('=== CONSOLE (' + consoleLines.length + ') ===');
    console.log(consoleLines.slice(-50).join('\n'));
    console.log('=== EXCEPTIONS (' + exceptionLines.length + ') ===');
    console.log(exceptionLines.slice(-20).join('\n'));
    console.log('=== NETWORK FAILURES (' + failedRequests.length + ') ===');
    console.log(failedRequests.slice(-30).join('\n'));

    clearTimeout(HARD_TIMEOUT);
    client.ws.close();
    process.exit(0);
})().catch((e) => {
    console.error('DRIVER_ERROR', e && e.message ? e.message : e);
    process.exit(1);
});
