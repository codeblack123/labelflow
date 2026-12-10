# Rencana Refactor: Shift Dinamis per Gudang (Surabaya Tanpa Shift)

## Tujuan

Saat ini aplikasi **mengasumsikan setiap gudang punya tepat dua shift: `akmal` dan `rian`**.
Refactor ini membuat daftar shift **dinamis per cabang (gudang)**:

- **Gudang Jakarta** → tetap shift `akmal` & `rian` (perilaku lama, tidak berubah).
- **Gudang Surabaya** → toko baru, **belum ada sistem shift**. Semua picker masuk
  **satu bucket tunggal**, dan **label shift disembunyikan** di UI. Picker tampil
  sebagai satu daftar datar (flat list), bukan dua kolom.

Modal "Pilih Picker", toolbar kunci shift, form tambah picker, dan log batch semuanya
membaca daftar shift dari konfigurasi cabang, bukan dari konstanta `'akmal' | 'rian'`.

---

## Prinsip Desain

1. **Satu sumber kebenaran**: daftar shift didefinisikan di `PICKER_BRANCH_SCOPES` per cabang.
2. **Backward compatible**: Jakarta tetap `akmal`/`rian`; data lama tidak berubah.
3. **`ShiftKey` jadi `string`** (bukan union literal), divalidasi terhadap daftar shift cabang aktif.
4. **UI iterasi dinamis**: kolom, tombol toolbar, dan toggle form di-render dari array shift.
5. **Surabaya = satu bucket tanpa label**: `shifts` berisi satu entri dengan `label: ''`
   (kosong) dan flag `hideLabel: true`. UI merender satu kolom penuh tanpa judul shift.
6. **SQL**: `shift_key` tetap `text` (sudah fleksibel); default `'akmal'` hanya relevan untuk Jakarta.

---

## Perubahan Tipe & Konfigurasi

### 1. `src/services/pickerScheduleService.ts`

**a. Ubah tipe `ShiftKey`**
```ts
// Sebelum
export type ShiftKey = 'akmal' | 'rian';

// Sesudah
export type ShiftKey = string; // divalidasi terhadap daftar shift cabang aktif
```

**b. Tambah tipe `PickerShiftDef` dan field `shifts` di `PickerBranchScope`**
```ts
export interface PickerShiftDef {
  key: string;        // nilai shift_key di DB, mis. 'akmal' atau 'surabaya'
  label: string;      // label tampil, mis. 'Shift Akmal'; '' bila label disembunyikan
  color: string;      // hex untuk dot/aksen, mis. '#EA580C'
  hideLabel?: boolean; // true = jangan tampilkan judul shift di UI (Surabaya)
}

export interface PickerBranchScope {
  // ...field lama...
  shifts: PickerShiftDef[];   // BARU
}
```

**c. Isi `shifts` per cabang**
```ts
jakarta: {
  // ...
  shifts: [
    { key: 'akmal', label: 'Shift Akmal', color: '#EA580C' },
    { key: 'rian',  label: 'Shift Rian',  color: '#737373' },
  ],
},
surabaya: {
  // ...
  shifts: [
    // Toko baru, belum ada shift. Satu bucket, label disembunyikan.
    { key: 'surabaya', label: '', color: '#0EA5E9', hideLabel: true },
  ],
},
```

**d. Helper baru**
```ts
export function getBranchShifts(): PickerShiftDef[] {
  return getPickerBranchScope().shifts;
}

export function getShiftLabelForBranch(shiftKey: string): string {
  const def = getPickerBranchScope().shifts.find((s) => s.key === shiftKey);
  return def?.label ?? shiftKey;
}

export function isValidShiftKey(shiftKey: string): boolean {
  return getPickerBranchScope().shifts.some((s) => s.key === shiftKey);
}

// true bila cabang aktif tidak memakai konsep shift (mis. Surabaya)
export function isShiftlessBranch(): boolean {
  const shifts = getPickerBranchScope().shifts;
  return shifts.length === 1 && shifts[0].hideLabel === true;
}
```

**e. Perbaiki fungsi yang memakai literal `'akmal'`/`'rian'`**
- `getLockedShift()` ([`:300`](../src/services/pickerScheduleService.ts:300)): validasi pakai `isValidShiftKey(parsed.shift)` atau `'all'`.
- `getShiftLabel()` ([`:334`](../src/services/pickerScheduleService.ts:334)): delegasi ke `getShiftLabelForBranch` untuk shift spesifik; `'all'` → 'Semua Shift'; bila `isShiftlessBranch()` → kembalikan `''`.
- `filterPickersByShift()` ([`:345`](../src/services/pickerScheduleService.ts:345)): filter `p.shiftKey === shiftFilter` tanpa cek literal.
- `fetchActivePickersWithScores()` ([`:761`](../src/services/pickerScheduleService.ts:761)): **jangan** coercion `shiftRaw === 'rian' ? 'rian' : 'akmal'`. Pakai `shiftRaw` apa adanya (lowercase), dan `shiftLabel` dari `getShiftLabelForBranch(shiftRaw)`.
- Extra picker ([`:791`](../src/services/pickerScheduleService.ts:791)): sama, pakai `parsed.shiftKey` apa adanya.
- `resetShiftClaimCounts()` ([`:870`](../src/services/pickerScheduleService.ts:870)): ganti cek literal dengan `if (shiftKey && shiftKey !== 'all') query = query.eq('shift_key', shiftKey)`.

### 2. `src/services/pickerClaimLogService.ts`

- `clearPickerClaimLogs()` ([`:200`](../src/services/pickerClaimLogService.ts:200)): ganti `if (shiftKey === 'akmal' || shiftKey === 'rian')` menjadi `if (shiftKey && shiftKey !== 'all')`.
- Backfill default ([`:505`](../src/services/pickerClaimLogService.ts:505)): `pickerShiftMap.get(detectedName) || getBranchShifts()[0]?.key || 'akmal'` (fallback ke shift pertama cabang, bukan hardcode 'akmal').

### 3. `src/components/PickerSelectorModal.tsx`

**a. Ganti dua useMemo tetap dengan satu map dinamis**
```ts
// Hapus akmalAll/rianAll/akmalFiltered/rianFiltered
const shifts = useMemo(() => getBranchShifts(), [data?.branchKey]);
const shiftless = useMemo(() => isShiftlessBranch(), [data?.branchKey]);
const shiftBuckets = useMemo(() => {
  const map = new Map<string, { all: ActivePickerItem[]; filtered: ActivePickerItem[] }>();
  for (const s of shifts) {
    map.set(s.key, {
      all: (data?.pickers ?? []).filter((p) => p.shiftKey === s.key),
      filtered: filtered.filter((p) => p.shiftKey === s.key),
    });
  }
  return map;
}, [shifts, data, filtered]);
```

**b. Toolbar kunci shift** ([`:1180-1200`](../src/components/PickerSelectorModal.tsx:1180)):
- Bila `shiftless` (Surabaya): **sembunyikan seluruh toolbar shift** (tidak ada tombol Akmal/Rian/Gabungan).
- Bila tidak: render tombol dari `shifts.map(...)` (label + jumlah dari `shiftBuckets.get(s.key).all.length`), plus tombol "Gabungan" tetap.

**c. Form tambah picker** ([`:1310-1330`](../src/components/PickerSelectorModal.tsx:1310)):
- Bila `shiftless`: **sembunyikan toggle shift**; `newPickerShift` otomatis = `shifts[0].key`.
- Bila tidak: render toggle dari `shifts.map(...)`; default `newPickerShift` = `shifts[0].key`.

**d. Render kolom** ([`:1381-1382`](../src/components/PickerSelectorModal.tsx:1381)):
```tsx
{shifts.map((s) => renderShiftColumn(s.key, s.label, shiftBuckets.get(s.key)!.filtered, shiftBuckets.get(s.key)!.all))}
```
Grid container ([`:1379`](../src/components/PickerSelectorModal.tsx:1379)): bila `shiftless` → satu kolom penuh (`grid-cols-1`); bila tidak → `md:grid-cols-2` (atau `repeat(${shifts.length}, minmax(0,1fr))` untuk fleksibilitas).

**e. `renderShiftColumn`** ([`:598`](../src/components/PickerSelectorModal.tsx:598)):
- Terima `title` yang bisa kosong. Bila `title === ''` (Surabaya), **jangan render header judul shift**; langsung tampilkan daftar picker.
- Ganti `const isAkmal = shiftKey === 'akmal'` dengan warna dari `getBranchShifts().find(s => s.key === shiftKey)?.color`.
- Tutorial ref ([`:707`](../src/components/PickerSelectorModal.tsx:707)): `shiftKey === shifts[0]?.key && idx === 0`.

**f. State `newPickerShift`** ([`:111`](../src/components/PickerSelectorModal.tsx:111)): inisialisasi dari `getBranchShifts()[0]?.key ?? 'akmal'`.

### 4. `src/App.tsx`

- Badge ringkasan shift ([`:2445-2463`](../src/App.tsx:2445)):
  - Bila `isShiftlessBranch()`: **sembunyikan badge shift** (Surabaya tidak punya shift).
  - Bila tidak: ganti ternary `'akmal'`/`'rian'` dengan lookup warna dari `getBranchShifts().find(s => s.key === lockedShift)?.color`, fallback abu-abu. Label pakai `getShiftLabel(lockedShift)`.

### 5. SQL — `setup_kalindosby_picker_schedule.sql`

- `shift_key text NOT NULL DEFAULT 'akmal'` ([`:30`](../setup_kalindosby_picker_schedule.sql:30)): default hanya relevan Jakarta. Untuk Surabaya, semua baris memakai `shift_key = 'surabaya'`. **Tidak wajib ubah struktur** karena `shift_key` sudah `text`; cukup pastikan data jadwal Surabaya memakai key `'surabaya'` (sama dengan `shifts` di konfigurasi).
- Tidak ada perubahan struktur tabel yang diperlukan.

---

## Diagram Alur (setelah refactor)

```mermaid
flowchart TD
    A[Gudang aktif berubah] --> B[applyPickerBranchContext]
    B --> C{resolvePickerBranchContext}
    C -->|nama/akun Surabaya| D[scope surabaya]
    C -->|nama/akun Jakarta| E[scope jakarta]
    D --> F[shifts = satu bucket hideLabel]
    E --> G[shifts = akmal + rian]
    F --> H[fetchActivePickersWithScores query kalindosby_*]
    G --> I[fetchActivePickersWithScores query tabel Jakarta]
    H --> J[Modal render 1 kolom tanpa judul shift]
    I --> K[Modal render 2 kolom Akmal/Rian]
    J --> L[Toolbar shift + toggle form disembunyikan]
    K --> M[Toolbar shift + toggle form tampil]
```

---

## Urutan Eksekusi (untuk Code mode)

1. **Service tipe & konfigurasi**: ubah `ShiftKey`, tambah `PickerShiftDef` (dengan `hideLabel`), `shifts` di scope, helper `getBranchShifts`/`getShiftLabelForBranch`/`isValidShiftKey`/`isShiftlessBranch`.
2. **Service fungsi**: perbaiki `getLockedShift`, `getShiftLabel`, `filterPickersByShift`, coercion di `fetchActivePickersWithScores`, `resetShiftClaimCounts`.
3. **Claim log service**: perbaiki `clearPickerClaimLogs` & fallback backfill.
4. **Modal**: ganti useMemo tetap → `shiftBuckets` dinamis; sembunyikan toolbar/toggle bila `shiftless`; render kolom dinamis; `renderShiftColumn` dukung judul kosong + warna dinamis; state default.
5. **App.tsx**: sembunyikan badge shift bila `shiftless`, selain itu badge dinamis.
6. **SQL**: pastikan data jadwal Surabaya memakai `shift_key = 'surabaya'`.
7. **Uji**: Jakarta tetap 2 kolom Akmal/Rian dengan toolbar; Surabaya tampil 1 daftar datar tanpa label shift; klaim, tambah picker, kecualikan, log batch semua berfungsi.

---

## Risiko & Catatan

- **Data lama**: log batch & claim lama memakai `shift_key` `akmal`/`rian`. Untuk Jakarta aman. Untuk Surabaya (toko baru) belum ada data, jadi tidak perlu migrasi.
- **`ShiftKey = string`** melemahkan type-safety; kompensasi dengan `isValidShiftKey()` di titik masuk (klaim, tambah picker, kunci shift).
- **Tutorial overlay** mengasumsikan posisi kolom; untuk Surabaya (1 kolom) geometri callout perlu dicek ulang.
- **Backfill R2** memakai `pickerShiftMap` dari picker aktif; pastikan picker Surabaya punya `shiftKey = 'surabaya'` dari jadwal.
- **Kunci shift di Surabaya**: karena hanya satu bucket, `setLockedShift` tetap boleh dipanggil dengan `'surabaya'`; UI tidak menampilkan pilihan, tapi logika klaim tetap konsisten.

---

## Yang TIDAK berubah

- Struktur tabel `kalindosby_*` (kolom `shift_key` sudah `text`).
- RPC `kalindosby_claim_picker_slot` (menerima `p_shift_key text`).
- Mekanisme realtime, RLS, dan isolasi tabel per cabang.
- Perilaku Jakarta (tetap Akmal & Rian, dua kolom, toolbar shift tampil).
