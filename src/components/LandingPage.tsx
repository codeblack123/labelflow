import React, { useState, useEffect } from "react";
import {
  Activity,
  ArrowRight,
  Check,
  FileSpreadsheet,
  Layers,
  Mail,
  MessageCircle,
  Moon,
  Phone,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { applyColorMode, ColorMode, getSavedColorMode } from "../utils/themeUtils";

interface LandingPageProps {
  onLogin?: () => void;
  onGetStarted?: () => void;
  onContactSales?: () => void;
  onSwitchView?: (view: "landing" | "login") => void;
}

const NAV = [
  { label: "Fitur", href: "#fitur" },
  { label: "Alur kerja", href: "#solusi" },
  { label: "Cabang", href: "#harga" },
  { label: "Panduan", href: "#sumber" },
];

const OPERATIONAL_FACTS = [
  { value: "100 × 150 mm", label: "Ukuran resi thermal standar" },
  { value: "Per cabang", label: "Database Rak & SKU terisolasi" },
  { value: "Cek ganda", label: "Deteksi AWB & Order ID duplikat" },
];

const PLATFORMS = ["Ginee", "Shopee", "TikTok Shop", "Lazada", "SPX · J&T · JNE"];

const FEATURES = [
  {
    code: "01",
    icon: FileSpreadsheet,
    title: "Pencocokan Excel & PDF",
    text: "Menggabungkan ekspor pesanan Ginee dengan file PDF resi asli per nomor AWB atau ID pesanan secara otomatis",
  },
  {
    code: "02",
    icon: ShieldCheck,
    title: "Isolasi SKU per gudang",
    text: "Setiap cabang seperti Gudang Jakarta dan Surabaya memakai daftar kode Rak & ID sendiri agar tidak pernah tertukar",
  },
  {
    code: "03",
    icon: Layers,
    title: "Batch per nama picker",
    text: "Pisahkan tumpukan resi per operator lewat Massal Pro, lengkap dengan deteksi pesanan yang sudah pernah dicetak",
  },
];

const SOLUTIONS = [
  {
    code: "01",
    title: "Tabel Rak & ID langsung di resi",
    text: "Baris item disusun mengikuti urutan lorong dan nomor rak, dengan pembungkus teks rapi agar kode rak panjang tidak menabrak kolom MSKU",
  },
  {
    code: "02",
    title: "Rekap, Bundling Pro & riwayat audit",
    text: "Mendukung format bundling otomatis, lembar packing list per batch, serta pencatatan riwayat cetak per gudang dan operator",
  },
];

const ACCESS_POINTS = [
  "Database Rak & SKU terpisah per cabang gudang",
  "Hak akses terpisah antara akun admin dan staf picker",
  "Pengaturan lebar kolom, font, dan format tabel dari panel admin",
];

const RESOURCES = [
  {
    code: "01",
    title: "Persiapan file Excel & PDF",
    text: "Pastikan ekspor pesanan Ginee dan file PDF resi asli berasal dari batch yang sama sebelum diproses per picker",
    href: "#fitur",
  },
  {
    code: "02",
    title: "Sinkronisasi pencetak lokal",
    text: "Setiap komputer packing menjalankan layanan backend lokal pada port 8001 untuk merender PDF secara langsung",
    href: "#solusi",
  },
];

// Contoh baris resi nyata sesuai format cetakan Label Flow
const LABEL_ROWS = [
  { rak: ["A2-55-BOX", "DAN PCS"], msku: "STAPLES-No.10W", qty: "2" },
  { rak: ["A5-209-BOX", "DAN PCS"], msku: "PULPEN-BP-376/1PCS", qty: "1" },
  { rak: ["B6-79-PCS"], msku: "CORRECTION-CF-S223", qty: "2" },
];

const COURIER_TALLY = [
  { name: "SPX Express", count: "14" },
  { name: "J&T Express", count: "9" },
  { name: "JNE Reguler", count: "5" },
];

const BARCODE_PATTERN =
  "repeating-linear-gradient(90deg, #14171F 0px, #14171F 2px, transparent 2px, transparent 4px, #14171F 4px, #14171F 5px, transparent 5px, transparent 8px, #14171F 8px, #14171F 11px, transparent 11px, transparent 13px)";

const SECTION = "px-6 sm:px-8 lg:px-12 py-20";

export default function LandingPage({
  onLogin = () => { },
  onGetStarted,
  onContactSales,
  onSwitchView,
}: LandingPageProps) {
  const [showSalesModal, setShowSalesModal] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>(() => getSavedColorMode());

  useEffect(() => {
    const sync = (e: Event) => {
      const next = (e as CustomEvent<ColorMode>).detail;
      if (next === "light" || next === "dark") setColorMode(next);
    };
    window.addEventListener("colormodechange", sync);
    return () => window.removeEventListener("colormodechange", sync);
  }, []);

  const toggleColorMode = () => {
    const next: ColorMode = colorMode === "dark" ? "light" : "dark";
    setColorMode(next);
    applyColorMode(next);
  };

  const handleAuth = () => {
    if (onSwitchView) {
      onSwitchView("login");
    } else if (onLogin && onLogin !== noop) {
      onLogin();
    } else if (onGetStarted) {
      onGetStarted();
    } else {
      onLogin();
    }
  };

  const handleSalesClick = () => {
    if (onContactSales) {
      onContactSales();
    } else {
      setShowSalesModal(true);
    }
  };

  const scrollTo = (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    e.preventDefault();
    const id = href.replace("#", "");
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: "smooth" });
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F5F0] text-[#14171F] font-['Plus_Jakarta_Sans',system-ui,sans-serif] antialiased selection:bg-[#1D4ED8]/15 selection:text-[#14171F]">
      {/* Navbar tenang & presisi */}
      <header className="sticky top-0 z-20 bg-[#F7F5F0]/95 backdrop-blur-sm border-b border-[#14171F]/10">
        <div className="mx-auto max-w-[1280px] h-16 px-6 sm:px-8 lg:px-12 flex items-center justify-between gap-4">
          <div className="flex items-center gap-10">
            {/* Logo kembali ke atas: tombol nyata, bukan tautan kosong */}
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              aria-label="Label Flow, gulir ke atas halaman"
              className="flex items-center gap-2.5 text-[#14171F] min-h-11 md:min-h-0"
            >
              <span className="w-8 h-8 rounded-lg bg-[#1D4ED8] text-white grid place-items-center">
                <Activity size={18} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <span className="text-[17px] font-semibold tracking-tight leading-none">
                Label Flow
              </span>
            </button>

            <nav aria-label="Navigasi utama" className="hidden md:flex items-center gap-7 text-[14px] font-medium text-[#4A505E]">
              {NAV.map((n) => (
                <a
                  key={n.href}
                  href={n.href}
                  onClick={(e) => scrollTo(e, n.href)}
                  className="hover:text-[#14171F] transition-colors duration-150"
                >
                  {n.label}
                </a>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleColorMode}
              aria-label={colorMode === "dark" ? "Beralih ke tema terang" : "Beralih ke tema gelap"}
              title={colorMode === "dark" ? "Tema terang" : "Tema gelap"}
              className="w-11 h-11 md:w-9 md:h-9 rounded-lg border border-[#14171F]/12 bg-white hover:bg-[#EFECE6] grid place-items-center text-[#4A505E] hover:text-[#14171F] transition-colors duration-150 cursor-pointer"
            >
              {colorMode === "dark" ? (
                <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Moon size={16} strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={handleAuth}
              className="h-11 md:h-9 px-4 rounded-lg bg-[#14171F] hover:bg-[#232836] text-[#F7F5F0] text-[14px] font-medium transition-colors duration-150"
            >
              Masuk
            </button>
          </div>
        </div>
      </header>

      <main>
        {/* Hero: split asimetris di atas bidang kertas thermal terang */}
        <section className="mx-auto max-w-[1280px] px-6 sm:px-8 lg:px-12 pt-12 pb-20 lg:pt-16 lg:pb-24">
          <div className="grid lg:grid-cols-12 gap-12 lg:gap-10 items-center">
            {/* Kolom kiri: copy langsung pada ruang tenang */}
            <div className="lg:col-span-6 max-w-[560px]">
              <p className="text-[13px] font-medium text-[#1D4ED8] font-['IBM_Plex_Mono',monospace] tabular-nums mb-4">
                Sistem cetak resi &amp; pemetaan rak gudang
              </p>
              <h1 className="text-[36px] sm:text-[44px] lg:text-[52px] font-semibold leading-[1.06] tracking-[-0.025em] text-[#14171F]">
                Resi PDF dan kode rak tercetak dalam satu lembar
              </h1>
              <p className="mt-5 text-[17px] leading-[1.6] text-[#4A505E] max-w-[500px]">
                Cocokkan ekspor Excel Ginee dengan file PDF resi dari Shopee, TikTok, dan Lazada. Tabel Rak &amp; ID disusun otomatis per gudang agar picker langsung mengambil barang tanpa salah rak.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleAuth}
                  className="h-12 px-5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[15px] font-medium inline-flex items-center gap-2 transition-colors duration-150"
                >
                  <span>Masuk ke sistem</span>
                  <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
                <a
                  href="#fitur"
                  onClick={(e) => scrollTo(e, "#fitur")}
                  className="h-12 px-5 rounded-lg bg-[#EFECE6] hover:bg-[#E6E2D9] border border-[#14171F]/10 text-[#14171F] text-[15px] font-medium inline-flex items-center transition-colors duration-150"
                >
                  Lihat cara kerja
                </a>
              </div>

              <dl className="mt-12 pt-6 border-t border-[#14171F]/10 grid grid-cols-1 sm:grid-cols-3 gap-6">
                {OPERATIONAL_FACTS.map((item) => (
                  <div key={item.value}>
                    <dd className="text-[16px] font-semibold text-[#14171F] tabular-nums">
                      {item.value}
                    </dd>
                    <dt className="mt-1 text-[13px] leading-snug text-[#5F6675]">
                      {item.label}
                    </dt>
                  </div>
                ))}
              </dl>
            </div>

            {/* Kolom kanan: pratinjau lembar resi thermal 100x150mm nyata + ringkasan batch */}
            <div className="lg:col-span-6 flex flex-col sm:flex-row lg:justify-end items-stretch gap-4">
              {/* Lembar resi thermal putih */}
              <div
                data-thermal-paper="true"
                className="flex-1 max-w-[380px] rounded-2xl bg-white border border-[#14171F]/15 shadow-[0_12px_32px_rgba(20,23,31,0.08)] p-5 text-[#14171F]"
                aria-label="Pratinjau lembar resi thermal dengan tabel Rak & ID"
              >
                {/* Header resi */}
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#14171F]/15">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-[#4A505E]">
                    <span className="text-[#14171F] font-semibold">Shopee</span>
                    <span>·</span>
                    <span>SPX Express</span>
                  </div>
                  <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#5F6675] tabular-nums">
                    No: 035
                  </span>
                </div>

                {/* Kode sortir & barcode */}
                <div className="py-3 flex flex-col items-center border-b border-[#14171F]/15">
                  <div className="px-4 py-1 border border-[#14171F] rounded text-[20px] font-semibold tracking-tight font-['IBM_Plex_Mono',monospace] tabular-nums">
                    AF-48
                  </div>
                  <div
                    className="mt-3 w-full h-9 opacity-90"
                    style={{ backgroundImage: BARCODE_PATTERN }}
                    aria-hidden="true"
                  />
                  <div className="mt-1.5 font-['IBM_Plex_Mono',monospace] text-[11px] text-[#4A505E] tracking-wide tabular-nums">
                    SPXID06131580886B
                  </div>
                </div>

                {/* Metadata pengirim & order */}
                <div className="py-2.5 text-[11px] leading-relaxed text-[#4A505E] border-b border-dashed border-[#14171F]/25 flex items-center justify-between gap-2">
                  <span className="truncate">Pengirim: Gudang Jakarta</span>
                  <span className="font-['IBM_Plex_Mono',monospace] text-[#14171F] font-medium tabular-nums shrink-0">
                    261127DYT9Q3P9
                  </span>
                </div>

                {/* Tabel Rak & ID | MSKU | Qty */}
                <div className="mt-3 rounded-lg border border-[#14171F]/20 overflow-hidden">
                  <div className="grid grid-cols-[1.05fr_1.5fr_0.45fr] bg-[#EFECE6] border-b border-[#14171F]/15 text-[11px] font-semibold text-[#14171F]">
                    <div className="px-2 py-1.5 text-center border-r border-[#14171F]/15">
                      Rak &amp; ID
                    </div>
                    <div className="px-2 py-1.5 border-r border-[#14171F]/15 truncate">
                      MSKU | PIC: SULAIMAN
                    </div>
                    <div className="px-2 py-1.5 text-center">Qty</div>
                  </div>

                  {LABEL_ROWS.map((row, idx) => (
                    <div
                      key={row.msku}
                      className={`grid grid-cols-[1.05fr_1.5fr_0.45fr] items-center text-[11px] ${idx < LABEL_ROWS.length - 1 ? "border-b border-[#14171F]/12" : ""
                        }`}
                    >
                      <div className="px-2 py-2 text-center font-medium text-[#14171F] border-r border-[#14171F]/12 leading-tight font-['IBM_Plex_Mono',monospace]">
                        {row.rak.map((line) => (
                          <div key={line}>{line}</div>
                        ))}
                      </div>
                      <div className="px-2 py-2 font-medium text-[#14171F] border-r border-[#14171F]/12 leading-tight break-words">
                        {row.msku}
                      </div>
                      <div className="px-2 py-2 text-center font-semibold text-[#14171F] tabular-nums">
                        {row.qty}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Kartu status batch gudang di sisi kanan */}
              <div className="sm:w-[210px] rounded-2xl bg-[#EFECE6] border border-[#14171F]/10 p-4 flex flex-col justify-between gap-5">
                <div>
                  <p className="text-[12px] text-[#5F6675]">Gudang aktif</p>
                  <p className="mt-0.5 text-[14px] font-semibold text-[#14171F]">
                    Gudang Jakarta
                  </p>

                  <div className="mt-4 pt-4 border-t border-[#14171F]/10">
                    <p className="text-[12px] text-[#5F6675]">Hasil pencocokan</p>
                    <p className="mt-1 text-[22px] font-semibold text-[#14171F] tabular-nums leading-none">
                      28 / 28
                    </p>
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#15803D] bg-[#ECFDF5] border border-[#15803D]/15 px-2 py-0.5 rounded-md tabular-nums">
                      0 duplikat AWB
                    </p>
                  </div>

                  <div className="mt-4 pt-4 border-t border-[#14171F]/10 space-y-2">
                    <p className="text-[12px] text-[#5F6675]">Ringkasan kurir</p>
                    {COURIER_TALLY.map((c) => (
                      <div
                        key={c.name}
                        className="flex items-center justify-between text-[12px] text-[#4A505E]"
                      >
                        <span>{c.name}</span>
                        <span className="font-['IBM_Plex_Mono',monospace] font-medium text-[#14171F] tabular-nums">
                          {c.count}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pt-3 border-t border-[#14171F]/10 font-['IBM_Plex_Mono',monospace] text-[11px] text-[#5F6675] leading-relaxed">
                  Format: 100×150mm
                  <br />
                  Sortir: Urutan rak
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Strip Platform */}
        <div className="bg-[#EFECE6] border-y border-[#14171F]/10 px-6 sm:px-8 lg:px-12 py-5">
          <div className="mx-auto max-w-[1280px] flex flex-wrap items-center justify-between gap-x-8 gap-y-2 text-[14px]">
            <span className="text-[#5F6675]">Mendukung file pesanan &amp; resi dari</span>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-2 text-[#14171F] font-medium">
              {PLATFORMS.map((p) => (
                <span key={p}>{p}</span>
              ))}
            </div>
          </div>
        </div>

        {/* Fitur */}
        <section id="fitur" className={`mx-auto max-w-[1280px] ${SECTION}`}>
          <div className="max-w-[560px]">
            <h2 className="text-[28px] sm:text-[34px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14171F]">
              Dibuat khusus untuk alur kerja tim packing harian
            </h2>
            <p className="mt-3 text-[16px] leading-[1.6] text-[#4A505E]">
              Mengurangi langkah manual saat memadukan data ekspor Ginee dan resi PDF sebelum dicetak
            </p>
          </div>

          <div className="mt-12 grid md:grid-cols-3 gap-6">
            {FEATURES.map(({ code, icon: Icon, title, text }) => (
              <article
                key={title}
                className="rounded-2xl bg-white border border-[#14171F]/10 p-6 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="w-10 h-10 rounded-lg bg-[#EFECE6] text-[#14171F] grid place-items-center">
                      <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                    </span>
                    <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#5F6675] tabular-nums">
                      {code}
                    </span>
                  </div>
                  <h3 className="mt-5 text-[18px] font-semibold text-[#14171F]">
                    {title}
                  </h3>
                  <p className="mt-2 text-[14px] leading-[1.6] text-[#4A505E]">{text}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Solusi / Alur kerja */}
        <section id="solusi" className="bg-[#EFECE6] border-y border-[#14171F]/10">
          <div className={`mx-auto max-w-[1280px] ${SECTION}`}>
            <div className="grid lg:grid-cols-12 gap-10 items-start">
              <div className="lg:col-span-4">
                <h2 className="text-[28px] sm:text-[34px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14171F]">
                  Dari file mentah ke resi siap tempel
                </h2>
                <p className="mt-3 text-[15px] leading-[1.6] text-[#4A505E]">
                  Setiap tahap menjaga agar picker tidak membolak-balik rak dan admin punya catatan batch yang jelas
                </p>
              </div>

              <ol className="lg:col-span-8 grid sm:grid-cols-2 gap-6">
                {SOLUTIONS.map((s) => (
                  <li
                    key={s.title}
                    className="rounded-2xl bg-white border border-[#14171F]/10 p-6"
                  >
                    <span className="font-['IBM_Plex_Mono',monospace] text-[12px] font-medium text-[#1D4ED8] tabular-nums">
                      {s.code}
                    </span>
                    <h3 className="mt-2 text-[18px] font-semibold text-[#14171F]">
                      {s.title}
                    </h3>
                    <p className="mt-2 text-[14px] leading-[1.6] text-[#4A505E]">{s.text}</p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* Akses cabang & implementasi */}
        <section id="harga" className={`mx-auto max-w-[1280px] ${SECTION}`}>
          <div className="rounded-2xl bg-white border border-[#14171F]/12 p-8 sm:p-10 grid lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7">
              <p className="text-[13px] font-medium text-[#1D4ED8]">
                Implementasi multi-cabang
              </p>
              <h2 className="mt-2 text-[28px] sm:text-[32px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14171F]">
                Pengaturan terpisah untuk tiap gudang operasional
              </h2>
              <ul className="mt-6 space-y-3 text-[15px] text-[#4A505E]">
                {ACCESS_POINTS.map((p) => (
                  <li key={p} className="flex items-start gap-3">
                    <Check
                      size={18}
                      strokeWidth={1.5}
                      className="text-[#1D4ED8] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="lg:col-span-5 lg:pl-8 lg:border-l lg:border-[#14171F]/10 flex flex-col justify-center">
              <p className="text-[13px] text-[#5F6675]">Paket cabang &amp; dukungan</p>
              <p className="mt-1 text-[32px] font-semibold tracking-tight text-[#14171F]">
                Kustom
              </p>
              <p className="mt-2 text-[14px] leading-[1.6] text-[#4A505E]">
                Penambahan cabang gudang, akun picker, serta penyesuaian template label disiapkan langsung untuk tim Anda
              </p>
              <button
                type="button"
                onClick={handleSalesClick}
                className="mt-6 h-11 px-5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[14px] font-medium transition-colors duration-150 w-full sm:w-auto"
              >
                Hubungi Tim Implementasi
              </button>
            </div>
          </div>
        </section>

        {/* Panduan operasional */}
        <section id="sumber" className="border-t border-[#14171F]/10 bg-[#EFECE6]">
          <div className={`mx-auto max-w-[1280px] ${SECTION}`}>
            <h2 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-[#14171F]">
              Panduan singkat operasional
            </h2>
            <div className="mt-8 grid sm:grid-cols-2 gap-6">
              {RESOURCES.map((r) => (
                <a
                  key={r.title}
                  href={r.href}
                  onClick={(e) => scrollTo(e, r.href)}
                  className="rounded-2xl bg-white border border-[#14171F]/10 hover:border-[#14171F]/25 p-6 transition-colors duration-150 block"
                >
                  <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#5F6675] tabular-nums">
                    {r.code}
                  </span>
                  <div className="mt-2 text-[17px] font-semibold text-[#14171F]">
                    {r.title}
                  </div>
                  <p className="mt-1.5 text-[14px] leading-[1.6] text-[#4A505E]">{r.text}</p>
                </a>
              ))}
            </div>
          </div>
        </section>

      </main>

      {/* Footer */}
      <footer className="border-t border-[#14171F]/10 bg-[#F7F5F0] px-6 sm:px-8 lg:px-12 py-8">
        <div className="mx-auto max-w-[1280px] flex flex-wrap items-center justify-between gap-4 text-[13px] text-[#5F6675]">
          <span>© 2026 Label Flow Warehouse Solutions</span>
          <span>Format standar 100 × 150 mm · Jakarta &amp; Surabaya</span>
        </div>
      </footer>

      {/* Modal Kontak Implementasi */}
      {showSalesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#14171F]/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-[0_16px_40px_rgba(20,23,31,0.16)] max-w-md w-full p-6 border border-[#14171F]/10 relative">
            <button
              type="button"
              onClick={() => setShowSalesModal(false)}
              aria-label="Tutup"
              className="absolute top-4 right-4 w-11 h-11 grid place-items-center text-[#5F6675] hover:text-[#14171F] rounded-lg hover:bg-[#EFECE6] transition-colors duration-150"
            >
              <X size={18} strokeWidth={1.5} />
            </button>
            <div className="w-10 h-10 bg-[#EFECE6] text-[#14171F] rounded-lg flex items-center justify-center mb-4">
              <MessageCircle size={18} strokeWidth={1.5} aria-hidden="true" />
            </div>
            <h3 className="text-[18px] font-semibold text-[#14171F]">
              Hubungi Tim Implementasi
            </h3>
            <p className="mt-1.5 text-[14px] text-[#4A505E] leading-[1.6]">
              Konsultasikan penambahan cabang gudang, akun operator picker, atau penyesuaian template label
            </p>
            <div className="mt-5 space-y-2.5">
              <a
                href="mailto:sales@labelflow.com?subject=Inquiry%20Label%20Flow"
                className="flex items-center gap-3 p-3.5 rounded-lg border border-[#14171F]/10 hover:border-[#1D4ED8] hover:bg-[#F7F5F0] text-[#14171F] transition-colors duration-150"
              >
                <Mail size={18} strokeWidth={1.5} className="text-[#4A505E]" aria-hidden="true" />
                <div className="text-left">
                  <div className="text-[12px] text-[#5F6675]">Email</div>
                  <div className="text-[14px] font-medium">sales@labelflow.com</div>
                </div>
              </a>
              <a
                href="https://wa.me/6281234567890?text=Halo%20tim%20Label%20Flow,%20saya%20ingin%20konsultasi%20setup%20gudang."
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-3 p-3.5 rounded-lg border border-[#14171F]/10 hover:border-[#1D4ED8] hover:bg-[#F7F5F0] text-[#14171F] transition-colors duration-150"
              >
                <Phone size={18} strokeWidth={1.5} className="text-[#4A505E]" aria-hidden="true" />
                <div className="text-left">
                  <div className="text-[12px] text-[#5F6675]">WhatsApp</div>
                  <div className="text-[14px] font-medium font-['IBM_Plex_Mono',monospace] tabular-nums">
                    +62 812-3456-7890
                  </div>
                </div>
              </a>
            </div>
            <button
              type="button"
              onClick={() => setShowSalesModal(false)}
              className="mt-5 w-full h-10 rounded-lg bg-[#EFECE6] hover:bg-[#E6E2D9] text-[#14171F] font-medium text-[14px] transition-colors duration-150"
            >
              Tutup
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const noop = () => { };
