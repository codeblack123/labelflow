import React, { useState, useEffect } from "react";
import {
  Activity,
  ArrowLeft,
  Eye,
  EyeOff,
  HelpCircle,
  Loader2,
  Moon,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { supabase } from "../supabaseClient";
import { applyColorMode, ColorMode, getSavedColorMode } from "../utils/themeUtils";

const BRANCH_RULES = [
  {
    code: "01",
    title: "Isolasi cabang otomatis",
    detail: "Akun kalindojkt dan kalindosby terhubung ke database Rak & SKU masing-masing",
  },
  {
    code: "02",
    title: "Pencocokan Excel & PDF",
    detail: "Validasi AWB dan deteksi order ganda berjalan sebelum file resi dicetak",
  },
  {
    code: "03",
    title: "Koneksi pencetak lokal",
    detail: "Memerlukan backend Python v1.0.8+ aktif pada port 8001 di komputer gudang",
  },
];

const INPUT_CLASS =
  "w-full h-11 px-4 rounded-lg border border-[#14171F]/15 bg-white text-[14px] text-[#14171F] placeholder:text-[#6C7383] " +
  "focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors duration-150";

interface LoginPageProps {
  onLogin?: (user: any) => void;
  onSubmit?: (data: { identifier: string; password: string; remember: boolean }) => Promise<void>;
  onBack?: () => void;
  onForgot?: () => void;
  onContactAdmin?: () => void;
  onSwitchView?: (view: "landing" | "login") => void;
}

export default function LoginPage({
  onLogin,
  onSubmit,
  onBack = () => {},
  onForgot,
  onContactAdmin,
  onSwitchView,
}: LoginPageProps) {
  const [useEmail, setUseEmail] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [showForgotModal, setShowForgotModal] = useState(false);
  const [showAdminModal, setShowAdminModal] = useState(false);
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

  // Muat kredensial tersimpan jika remember me aktif
  useEffect(() => {
    const saved = localStorage.getItem("remember_me_creds");
    if (saved) {
      try {
        const { u, p } = JSON.parse(saved);
        setIdentifier(u || "");
        setPassword(p || "");
        setRemember(true);
        if (u && u.includes("@") && !u.endsWith("@labelflow.com")) {
          setUseEmail(true);
        }
      } catch (e) {
        console.error("Failed to parse saved creds", e);
      }
    }
  }, []);

  const handleBackToLanding = () => {
    if (onSwitchView) {
      onSwitchView("landing");
    } else {
      onBack();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError(`Isi ${useEmail ? "email" : "username"} dan kata sandi terlebih dahulu.`);
      return;
    }
    setLoading(true);
    setError("");

    try {
      if (onSubmit) {
        await onSubmit({ identifier: identifier.trim(), password, remember });
        return;
      }

      const cleanInput = identifier.toLowerCase().trim();
      const withDomain = cleanInput.includes("@") ? cleanInput : `${cleanInput}@labelflow.com`;
      const withoutDomain = cleanInput.replace("@labelflow.com", "");

      const { data, error: dbError } = await supabase
        .from("auth_users")
        .select("*")
        .or(`username.eq.${cleanInput},username.eq.${withDomain},username.eq.${withoutDomain}`)
        .eq("password", password)
        .maybeSingle();

      if (dbError) {
        console.error("[LoginPage] Supabase query error:", dbError);
        if (dbError.code === "42501" || dbError.message?.includes("permission denied")) {
          throw new Error(
            "Izin akses database Supabase terblokir (Permission Denied/RLS). Hubungi administrator sistem."
          );
        }
        throw new Error(dbError.message || "Terjadi kesalahan saat memverifikasi akun.");
      }

      if (!data) {
        throw new Error("Username atau kata sandi tidak valid. Periksa kembali data Anda.");
      }

      if (data.status && data.status.toLowerCase() === "nonaktif") {
        throw new Error("Akun Anda sedang dinonaktifkan. Hubungi admin cabang.");
      }

      if (remember) {
        localStorage.setItem("remember_me_creds", JSON.stringify({ u: identifier, p: password }));
      } else {
        localStorage.removeItem("remember_me_creds");
      }

      if (onLogin) {
        onLogin(data);
      }
    } catch (err: any) {
      setError(err?.message || "Login gagal. Periksa data Anda lalu coba lagi.");
    } finally {
      setLoading(false);
    }
  };

  const handleForgotClick = () => {
    if (onForgot) {
      onForgot();
    } else {
      setShowForgotModal(true);
    }
  };

  const handleContactAdminClick = () => {
    if (onContactAdmin) {
      onContactAdmin();
    } else {
      setShowAdminModal(true);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F5F0] text-[#14171F] font-['Plus_Jakarta_Sans',system-ui,sans-serif] antialiased flex flex-col justify-between px-6 sm:px-8 lg:px-12 py-8">
      {/* Header ringkas */}
      <header className="mx-auto w-full max-w-[1120px] flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={handleBackToLanding}
          className="inline-flex items-center gap-2 text-[14px] font-medium text-[#4A505E] hover:text-[#14171F] transition-colors duration-150"
        >
          <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>Kembali ke beranda</span>
        </button>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-[#1D4ED8] text-white grid place-items-center">
              <Activity size={18} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <span className="text-[16px] font-semibold tracking-tight text-[#14171F]">
              Label Flow
            </span>
          </div>
          <button
            type="button"
            onClick={toggleColorMode}
            aria-label={colorMode === "dark" ? "Beralih ke tema terang" : "Beralih ke tema gelap"}
            title={colorMode === "dark" ? "Tema terang" : "Tema gelap"}
            className="w-9 h-9 rounded-lg border border-[#14171F]/12 bg-white hover:bg-[#EFECE6] grid place-items-center text-[#4A505E] hover:text-[#14171F] transition-colors duration-150 cursor-pointer"
          >
            {colorMode === "dark" ? (
              <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Moon size={16} strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Konten utama: panel konteks gudang + form login */}
      <main className="mx-auto w-full max-w-[1120px] my-10 grid lg:grid-cols-12 gap-8 items-stretch">
        {/* Panel kiri: catatan operasional cabang */}
        <aside className="lg:col-span-6 rounded-2xl bg-[#EFECE6] border border-[#14171F]/10 p-8 sm:p-10 flex flex-col justify-between gap-8">
          <div>
            <p className="font-['IBM_Plex_Mono',monospace] text-[12px] font-medium text-[#1D4ED8] tabular-nums">
              Portal operasional gudang
            </p>
            <h2 className="mt-3 text-[28px] sm:text-[32px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14171F]">
              Masuk sesuai cabang gudang Anda
            </h2>
            <p className="mt-3 text-[15px] leading-[1.6] text-[#4A505E] max-w-[440px]">
              Setiap akun admin dan staf picker otomatis terhubung ke daftar kode Rak &amp; SKU cabangnya sehingga data Jakarta dan Surabaya tetap terpisah
            </p>
          </div>

          <div className="rounded-xl bg-white border border-[#14171F]/10 divide-y divide-[#14171F]/10">
            {BRANCH_RULES.map((rule) => (
              <div key={rule.code} className="p-4 flex items-start gap-4">
                <span className="font-['IBM_Plex_Mono',monospace] text-[12px] font-medium text-[#6C7383] tabular-nums pt-0.5 shrink-0">
                  {rule.code}
                </span>
                <div>
                  <div className="text-[14px] font-semibold text-[#14171F]">
                    {rule.title}
                  </div>
                  <p className="mt-1 text-[13px] leading-[1.5] text-[#4A505E]">
                    {rule.detail}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#14171F]/10 text-[12px] text-[#6C7383] font-['IBM_Plex_Mono',monospace] tabular-nums">
            <span>Backend lokal: port 8001</span>
            <span>Wajib v1.0.8+</span>
          </div>
        </aside>

        {/* Panel kanan: form login */}
        <section className="lg:col-span-6 rounded-2xl bg-white border border-[#14171F]/12 shadow-[0_12px_32px_rgba(20,23,31,0.06)] p-8 sm:p-10 flex flex-col justify-center">
          <div className="mx-auto w-full max-w-[400px]">
            <h1 className="text-[28px] sm:text-[32px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#14171F]">
              Masuk ke akun Anda
            </h1>
            <p className="mt-2 text-[14px] leading-[1.6] text-[#4A505E]">
              Masukkan {useEmail ? "email" : "username"} dan kata sandi untuk membuka ruang kerja pemrosesan label
            </p>

            <form onSubmit={handleSubmit} noValidate className="mt-7">
              <div className="flex items-center justify-between mb-2">
                <label htmlFor="identifier" className="text-[13px] font-medium text-[#14171F]">
                  {useEmail ? "Email" : "Username"}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setUseEmail((v) => !v);
                    setError("");
                  }}
                  className="text-[13px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] transition-colors duration-150"
                >
                  {useEmail ? "Ganti ke username" : "Ganti ke email"}
                </button>
              </div>
              <input
                id="identifier"
                type={useEmail ? "email" : "text"}
                autoComplete={useEmail ? "email" : "username"}
                placeholder={useEmail ? "nama@labelflow.com" : "Contoh: kalindojkt"}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className={`${INPUT_CLASS} mb-5`}
              />

              <div className="flex items-center justify-between mb-2">
                <label htmlFor="password" className="text-[13px] font-medium text-[#14171F]">
                  Kata sandi
                </label>
                <button
                  type="button"
                  onClick={handleForgotClick}
                  className="text-[13px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] transition-colors duration-150"
                >
                  Lupa kata sandi
                </button>
              </div>
              <div className="relative mb-4">
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Masukkan kata sandi"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`${INPUT_CLASS} pr-11`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 grid place-items-center text-[#6C7383] hover:text-[#14171F] rounded-md transition-colors duration-150"
                >
                  {showPassword ? (
                    <EyeOff size={18} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Eye size={18} strokeWidth={1.5} aria-hidden="true" />
                  )}
                </button>
              </div>

              <label className="mb-6 flex items-center gap-2.5 min-h-[40px] text-[14px] text-[#4A505E] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="w-4 h-4 accent-[#1D4ED8] rounded cursor-pointer"
                />
                <span>Ingat akun di perangkat ini</span>
              </label>

              {error && (
                <div
                  role="alert"
                  className="mb-5 rounded-lg border border-[#DC2626]/25 bg-[#FEF2F2] px-4 py-3 text-[13px] font-medium text-[#B91C1C]"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full h-12 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-70 disabled:cursor-not-allowed text-white font-medium text-[15px] inline-flex items-center justify-center gap-2 transition-colors duration-150"
              >
                {loading ? (
                  <>
                    <Loader2 size={18} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
                    <span>Memverifikasi…</span>
                  </>
                ) : (
                  <span>Masuk ke Akun</span>
                )}
              </button>
            </form>

            <p className="mt-7 pt-5 border-t border-[#14171F]/10 text-center text-[13px] text-[#6C7383]">
              Belum memiliki akun cabang?{" "}
              <button
                type="button"
                onClick={handleContactAdminClick}
                className="font-medium text-[#1D4ED8] hover:text-[#1E40AF] transition-colors duration-150"
              >
                Info akses admin
              </button>
            </p>
          </div>
        </section>
      </main>

      {/* Footer tipis */}
      <footer className="mx-auto w-full max-w-[1120px] flex flex-wrap items-center justify-between gap-4 text-[12px] text-[#6C7383]">
        <span>© 2026 Label Flow Warehouse Solutions</span>
        <span>Format resi 100 × 150 mm · Jakarta &amp; Surabaya</span>
      </footer>

      {/* Modal Lupa Kata Sandi */}
      {showForgotModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#14171F]/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-[0_16px_40px_rgba(20,23,31,0.16)] max-w-md w-full p-6 border border-[#14171F]/10 relative">
            <button
              type="button"
              onClick={() => setShowForgotModal(false)}
              aria-label="Tutup"
              className="absolute top-4 right-4 text-[#6C7383] hover:text-[#14171F] p-1.5 rounded-lg hover:bg-[#EFECE6] transition-colors duration-150"
            >
              <X size={18} strokeWidth={1.5} />
            </button>
            <div className="w-10 h-10 bg-[#EFECE6] text-[#14171F] rounded-lg flex items-center justify-center mb-4">
              <HelpCircle size={18} strokeWidth={1.5} aria-hidden="true" />
            </div>
            <h3 className="text-[18px] font-semibold text-[#14171F]">
              Reset kata sandi
            </h3>
            <p className="mt-2 text-[14px] text-[#4A505E] leading-[1.6]">
              Demi keamanan akses gudang, pembaruan kata sandi akun staf dikelola langsung oleh admin cabang masing-masing melalui menu Admin → User Manager
            </p>
            <button
              type="button"
              onClick={() => setShowForgotModal(false)}
              className="mt-5 w-full h-10 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium text-[14px] transition-colors duration-150"
            >
              Mengerti
            </button>
          </div>
        </div>
      )}

      {/* Modal Info Akses Admin */}
      {showAdminModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#14171F]/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-[0_16px_40px_rgba(20,23,31,0.16)] max-w-md w-full p-6 border border-[#14171F]/10 relative">
            <button
              type="button"
              onClick={() => setShowAdminModal(false)}
              aria-label="Tutup"
              className="absolute top-4 right-4 text-[#6C7383] hover:text-[#14171F] p-1.5 rounded-lg hover:bg-[#EFECE6] transition-colors duration-150"
            >
              <X size={18} strokeWidth={1.5} />
            </button>
            <div className="w-10 h-10 bg-[#EFECE6] text-[#14171F] rounded-lg flex items-center justify-center mb-4">
              <ShieldCheck size={18} strokeWidth={1.5} aria-hidden="true" />
            </div>
            <h3 className="text-[18px] font-semibold text-[#14171F]">
              Pendaftaran akun cabang
            </h3>
            <p className="mt-2 text-[14px] text-[#4A505E] leading-[1.6]">
              Pembuatan akun operator picker baru dan penetapan akses gudang (Jakarta atau Surabaya) dilakukan dari akun admin utama cabang di panel Admin
            </p>
            <div className="mt-4 rounded-xl bg-[#F7F5F0] border border-[#14171F]/10 p-4 space-y-2 text-[13px] text-[#4A505E]">
              <div className="flex items-center justify-between">
                <span>Cabang Jakarta</span>
                <span className="font-['IBM_Plex_Mono',monospace] text-[#14171F]">kalindojkt</span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-[#14171F]/10">
                <span>Cabang Surabaya</span>
                <span className="font-['IBM_Plex_Mono',monospace] text-[#14171F]">kalindosby</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAdminModal(false)}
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
