const https = require('https');

const BASE = 'https://light-specialty-cadillac-successful.trycloudflare.com';
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyAgCiAgICAicm9sZSI6ICJhbm9uIiwKICAgICJpc3MiOiAic3VwYWJhc2UtZGVtbyIsCiAgICAiaWF0IjogMTY0MTc2OTIwMCwKICAgICJleHAiOiAxNzk5NTM1NjAwCn0.dc_X5iR_VP_qT0zsiyj_I_OZ2T9FtRU2BBNWN8Bu4GE';

function get(path) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + path);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        headers: {
          apikey: KEY,
          Authorization: 'Bearer ' + KEY,
          'Content-Type': 'application/json',
          Prefer: 'count=exact',
        },
      },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () =>
          resolve({ status: res.statusCode, range: res.headers['content-range'], body: d })
        );
      }
    );
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

(async () => {
  const tables = [
    'kalindosby_leader_off_schedules',
    'kalindosby_picker_daily_claims',
    'kalindosby_picker_daily_exclusions',
  ];

  for (const t of tables) {
    const r = await get(`/rest/v1/${t}?select=*&limit=5`);
    console.log(`\n=== ${t} ===`);
    console.log('status:', r.status, '| count-range:', r.range);
    if (r.status >= 400) {
      console.log('body:', r.body.slice(0, 400));
      continue;
    }
    let rows = [];
    try { rows = JSON.parse(r.body); } catch (e) { console.log('parse err', r.body.slice(0, 200)); }
    console.log('sample rows:', rows.length);
    for (const row of rows) console.log(JSON.stringify(row));
  }

  // shift_key distribution for schedules
  console.log('\n=== shift_key distribution (schedules) ===');
  const r2 = await get('/rest/v1/kalindosby_leader_off_schedules?select=shift_key');
  if (r2.status < 400) {
    const rows = JSON.parse(r2.body);
    const dist = {};
    for (const row of rows) dist[row.shift_key] = (dist[row.shift_key] || 0) + 1;
    console.log('total rows:', rows.length, '| dist:', JSON.stringify(dist));
  } else {
    console.log('status', r2.status, r2.body.slice(0, 300));
  }

  // claims distribution
  console.log('\n=== claims rows ===');
  const r3 = await get('/rest/v1/kalindosby_picker_daily_claims?select=work_date,shift_key,staff_name,assign_count&order=work_date.desc&limit=20');
  if (r3.status < 400) {
    const rows = JSON.parse(r3.body);
    console.log('rows:', rows.length);
    for (const row of rows) console.log(JSON.stringify(row));
  } else {
    console.log('status', r3.status, r3.body.slice(0, 300));
  }
})();
