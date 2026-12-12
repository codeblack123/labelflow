// Simulasi join claimMap dengan pemecahan nama gabungan ("GITA, MILA").
// Membaca data live dari Supabase VPS lalu meniru logika fetchActivePickersWithScores.
const BASE = 'https://light-specialty-cadillac-successful.trycloudflare.com';
const KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyAgCiAgICAicm9sZSI6ICJhbm9uIiwKICAgICJpc3MiOiAic3VwYWJhc2UtZGVtbyIsCiAgICAiaWF0IjogMTY0MTc2OTIwMCwKICAgICJleHAiOiAxNzk5NTM1NjAwCn0.dc_X5iR_VP_qT0zsiyj_I_OZ2T9FtRU2BBNWN8Bu4GE';

const headers = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function get(path) {
  const res = await fetch(`${BASE}/rest/v1/${path}`, { headers });
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

function coerceShiftKey(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return 'surabaya';
  if (v === 'akmal' || v === 'rian') return 'surabaya';
  return v;
}

async function main() {
  const claims = await get(
    'kalindosby_picker_daily_claims?select=shift_key,staff_name,assign_count,last_claimed_by,last_claimed_at'
  );
  const schedule = await get(
    'kalindosby_leader_off_schedules?select=shift_key,staff_name,tab_key&tab_key=eq.picker'
  );

  const claimMap = new Map();
  for (const row of claims) {
    const rawName = String(row.staff_name ?? '').trim().toUpperCase();
    if (!rawName) continue;
    const shiftKey = coerceShiftKey(row.shift_key);
    const nextCount = Number(row.assign_count ?? 0);
    const nextAt = row.last_claimed_at ?? null;
    const nextBy = row.last_claimed_by ?? null;
    const names = rawName.split(/[,;/|]+/).map((n) => n.trim()).filter(Boolean);
    for (const staffName of names.length > 0 ? names : [rawName]) {
      const key = `${shiftKey}::${staffName}`;
      const prev = claimMap.get(key);
      if (!prev) {
        claimMap.set(key, { assignCount: nextCount, lastClaimedBy: nextBy, lastClaimedAt: nextAt });
      } else {
        const prevAt = prev.lastClaimedAt ? Date.parse(prev.lastClaimedAt) : 0;
        const nextAtMs = nextAt ? Date.parse(nextAt) : 0;
        claimMap.set(key, {
          assignCount: prev.assignCount + nextCount,
          lastClaimedBy: nextAtMs >= prevAt ? (nextBy ?? prev.lastClaimedBy) : prev.lastClaimedBy,
          lastClaimedAt: nextAtMs >= prevAt ? nextAt : prev.lastClaimedAt,
        });
      }
    }
  }

  console.log('claimMap keys:', [...claimMap.keys()].join(', '));

  const seen = new Set();
  const results = [];
  for (const row of schedule) {
    const staffName = String(row.staff_name ?? '').trim().toUpperCase();
    if (!staffName) continue;
    const shiftKey = coerceShiftKey(row.shift_key);
    const k = `${shiftKey}::${staffName}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const claim = claimMap.get(k);
    results.push({ staffName, count: claim?.assignCount ?? 0 });
  }

  results.sort((a, b) => a.count - b.count || a.staffName.localeCompare(b.staffName));
  console.log(results.map((r) => `${r.staffName} ${r.count}x`).join(', '));
  console.log('total assign:', results.reduce((s, r) => s + r.count, 0));
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
