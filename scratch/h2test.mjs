// Test the live asset over real HTTP/2 (what Chrome uses) vs HTTP/1.1.
// Reports bytes received, whether the stream ends, and timing.
import http2 from 'node:http2';
import https from 'node:https';

const HOST = 'www.labelflow.my.id';
const PATHS = ['/assets/index-b-I4cmYe.js', '/'];

function h2get(path) {
    return new Promise((resolve) => {
        const started = Date.now();
        let bytes = 0;
        let headers = null;
        let ended = false;
        let err = null;
        const client = http2.connect(`https://${HOST}`);
        const timer = setTimeout(() => {
            try { client.destroy(); } catch { }
            resolve({ path, proto: 'h2', ended, bytes, ms: Date.now() - started, err: err || 'TIMEOUT_30s', headers });
        }, 30000);
        client.on('error', (e) => { err = 'client:' + e.message; });
        const req = client.request({
            ':path': path,
            ':method': 'GET',
            'accept-encoding': 'gzip, deflate, br, zstd',
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
        });
        req.on('response', (h) => { headers = h; });
        req.on('data', (c) => { bytes += c.length; });
        req.on('end', () => {
            ended = true;
            clearTimeout(timer);
            try { client.close(); } catch { }
            resolve({ path, proto: 'h2', ended, bytes, ms: Date.now() - started, err, headers });
        });
        req.on('error', (e) => {
            err = 'req:' + e.message;
            clearTimeout(timer);
            try { client.close(); } catch { }
            resolve({ path, proto: 'h2', ended, bytes, ms: Date.now() - started, err, headers });
        });
        req.end();
    });
}

function h1get(path) {
    return new Promise((resolve) => {
        const started = Date.now();
        let bytes = 0;
        let headers = null;
        let ended = false;
        let err = null;
        const req = https.request({
            host: HOST,
            path,
            method: 'GET',
            headers: {
                'accept-encoding': 'gzip, deflate, br',
                'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
            },
        }, (res) => {
            headers = res.headers;
            res.on('data', (c) => { bytes += c.length; });
            res.on('end', () => {
                ended = true;
                resolve({ path, proto: 'h1', ended, bytes, ms: Date.now() - started, err, headers });
            });
            res.on('error', (e) => { err = 'res:' + e.message; });
        });
        req.setTimeout(30000, () => { err = 'TIMEOUT_30s'; req.destroy(); });
        req.on('error', (e) => {
            err = 'req:' + e.message;
            resolve({ path, proto: 'h1', ended, bytes, ms: Date.now() - started, err, headers });
        });
        req.end();
    });
}

function brief(r) {
    const h = r.headers || {};
    return `${r.proto} ${r.path} ended=${r.ended} bytes=${r.bytes} ms=${r.ms} err=${r.err || '-'} ` +
        `enc=${h['content-encoding'] || '-'} te=${h['transfer-encoding'] || '-'} cl=${h['content-length'] || '-'} status=${h[':status'] || h.status || '-'}`;
}

(async () => {
    for (const p of PATHS) {
        console.log(brief(await h2get(p)));
    }
    for (const p of PATHS) {
        console.log(brief(await h1get(p)));
    }
    process.exit(0);
})();
