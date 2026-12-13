import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, KeyRound, QrCode, RefreshCw, ShieldCheck, X } from "lucide-react";
import { ROLE_LABELS } from "@sita/shared";
import { auth, type RoleCode, type TotpSetupPayload } from "@/lib/api";
import { Button, Input, Label } from "./ui";

interface RoleSwitchAuthModalProps {
  open: boolean;
  targetRole: RoleCode | null; // null apabila dibuka hanya untuk mendaftarkan/mengatur Authenticator tanpa pindah peran
  totpEnabled: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  /** Wajib diaktifkan: sembunyikan tombol tutup/batal agar pengguna menyelesaikan 2FA. */
  required?: boolean;
  onLogout?: () => void;
}

export function RoleSwitchAuthModal({
  open,
  targetRole,
  totpEnabled,
  onClose,
  onSuccess,
  required = false,
  onLogout,
}: RoleSwitchAuthModalProps) {
  const [mode, setMode] = useState<"verify" | "setup" | "confirm-reset">(totpEnabled ? "verify" : "setup");
  const [setupData, setSetupData] = useState<TotpSetupPayload | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [resetCurrentCode, setResetCurrentCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setOtpCode("");
    setResetCurrentCode("");
    setCopied(false);

    if (totpEnabled && targetRole) {
      setMode("verify");
      setSetupData(null);
    } else if (totpEnabled && !targetRole) {
      setMode("confirm-reset");
      setSetupData(null);
    } else {
      setMode("setup");
      setSetupData(null);
      setLoadingQr(true);
      auth
        .setupTotp()
        .then((res) => setSetupData(res))
        .catch((err: any) => {
          if (err?.code === "TOTP_ALREADY_ENABLED") {
            setMode(targetRole ? "verify" : "confirm-reset");
          } else {
            setErrorMsg(err?.message ?? "Gagal memuat QR Authenticator");
          }
        })
        .finally(() => setLoadingQr(false));
    }
  }, [open, totpEnabled, targetRole]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting && !required) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, required, onClose]);

  if (!open) return null;

  const targetRoleLabel = targetRole ? (ROLE_LABELS[targetRole] ?? targetRole) : null;

  const handleCopySecret = async () => {
    if (!setupData?.secret) return;
    try {
      await navigator.clipboard.writeText(setupData.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback jika clipboard API diblokir
    }
  };

  const handleRequestResetQr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetCurrentCode.length !== 6) return;
    setErrorMsg(null);
    setLoadingQr(true);
    try {
      const data = await auth.setupTotp(resetCurrentCode);
      setSetupData(data);
      setResetCurrentCode("");
      setOtpCode("");
      setMode("setup");
    } catch (err: any) {
      setErrorMsg(err?.message ?? "Kode Authenticator saat ini tidak valid");
    } finally {
      setLoadingQr(false);
    }
  };

  const handleVerifySetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otpCode.length !== 6 || submitting) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await auth.verifyTotpSetup(otpCode, targetRole ?? undefined);
      onSuccess?.();
      if (targetRole && res.switched) {
        window.location.href = "/";
        return;
      }
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message ?? "Kode 6 digit tidak sesuai");
      setSubmitting(false);
    }
  };

  const handleVerifyRoleSwitchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetRole || otpCode.length !== 6 || submitting) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await auth.switchRole(targetRole, otpCode);
      onSuccess?.();
      window.location.href = "/";
    } catch (err: any) {
      if (err?.code === "TOTP_SETUP_REQUIRED") {
        setMode("setup");
        setLoadingQr(true);
        auth
          .setupTotp()
          .then((res) => setSetupData(res))
          .catch((e2: any) => setErrorMsg(e2?.message ?? "Gagal memuat QR"))
          .finally(() => setLoadingQr(false));
      } else {
        setErrorMsg(err?.message ?? "Verifikasi kode Authenticator gagal");
      }
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onClick={() => {
        if (!submitting && !required) onClose();
      }}
    >
      <div
        className="relative w-full max-w-md rounded-2xl border border-border bg-white p-5 sm:p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Modal */}
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-border">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-white">
              {mode === "setup" ? <QrCode size={20} /> : <ShieldCheck size={20} />}
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-foreground leading-tight">
                {mode === "setup"
                  ? required
                    ? "Aktifkan Authenticator 2FA"
                    : "Pindai QR Authenticator"
                  : mode === "confirm-reset"
                    ? "Atur Ulang QR Authenticator"
                    : "Verifikasi Authenticator"}
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {targetRoleLabel
                  ? `Otorisasi pindah peran ke ${targetRoleLabel}`
                  : required
                    ? "Wajib diaktifkan sebelum melanjutkan"
                    : "Keamanan 2FA Pergantian Peran SITA"}
              </p>
            </div>
          </div>

          {!required && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              disabled={submitting}
              onClick={onClose}
              aria-label="Tutup"
            >
              <X size={17} />
            </Button>
          )}
        </div>

        {errorMsg && (
          <div className="mt-3 rounded-lg border border-border border-l-4 border-l-red-600 bg-white px-3.5 py-2.5 text-xs text-red-700 font-medium">
            {errorMsg}
          </div>
        )}

        {/* MODE 1: PENDAFTARAN & SCAN QR AUTHENTICATOR */}
        {mode === "setup" && (
          <form onSubmit={handleVerifySetupSubmit} className="mt-4 flex flex-col gap-4">
            {required && (
              <div className="rounded-lg border border-border border-l-4 border-l-amber-600 bg-white px-3.5 py-2.5 text-xs font-medium text-amber-800">
                Authenticator 2FA wajib diaktifkan terlebih dahulu sebelum Anda dapat melanjutkan.
              </div>
            )}
            <div className="rounded-xl bg-slate-50 border border-border p-3 text-xs text-muted-foreground leading-relaxed">
              <ol className="list-decimal pl-4 space-y-1">
                <li>
                  Buka ekstensi browser <strong className="text-foreground">Authenticator</strong>, klik ikon{" "}
                  <strong className="text-foreground">Scan QR Code</strong> (pemindai layar), lalu seleksi kotak QR di bawah.
                </li>
                <li>
                  Masukkan <strong className="text-foreground">kode 6 digit</strong> yang tampil di ekstensi untuk menyimpan
                  {targetRoleLabel ? ` & beralih ke ${targetRoleLabel}` : ""}.
                </li>
              </ol>
            </div>

            {loadingQr ? (
              <div className="py-10 text-center text-xs text-muted-foreground">Menyiapkan kode QR aman…</div>
            ) : setupData ? (
              <div className="flex flex-col items-center gap-3">
                {/* Area QR kontras tinggi dengan quiet-zone putih agar ekstensi Chrome Authenticator mudah memindai */}
                <div className="rounded-xl border-2 border-slate-200 bg-white p-3 shadow-xs">
                  <img
                    src={setupData.qrDataUrl}
                    alt="QR Code Authenticator SITA"
                    className="h-52 w-52 sm:h-56 sm:w-56 object-contain select-none"
                  />
                </div>

                {/* Kunci Manual Base32 */}
                <div className="w-full rounded-lg border border-border bg-slate-50 px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                      <KeyRound size={12} /> Kunci Manual ({setupData.accountLabel}):
                    </span>
                    <button
                      type="button"
                      onClick={handleCopySecret}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                    >
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      {copied ? "Tersalin" : "Salin"}
                    </button>
                  </div>
                  <div className="mt-1 font-mono text-xs font-bold tracking-wider text-foreground break-all select-all">
                    {setupData.secret}
                  </div>
                </div>
              </div>
            ) : null}

            <div>
              <Label className="text-xs font-semibold">Kode 6 Digit dari Ekstensi Authenticator</Label>
              <Input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={6}
                autoFocus
                className="mt-1 text-center font-mono text-lg tracking-[0.35em] font-bold h-11"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                required
              />
            </div>

            <div className={`flex items-center gap-2 pt-1 ${required ? "justify-between" : "justify-end"}`}>
              {required && onLogout ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground"
                  onClick={onLogout}
                  disabled={submitting}
                >
                  Keluar
                </Button>
              ) : null}
              <div className="flex items-center gap-2">
                {!required && (
                  <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting}>
                    Batal
                  </Button>
                )}
                <Button type="submit" size="sm" disabled={otpCode.length !== 6 || submitting || loadingQr || !setupData}>
                  {submitting
                    ? "Memverifikasi…"
                    : targetRoleLabel
                      ? `Simpan & Beralih ke ${targetRoleLabel}`
                      : "Simpan & Aktifkan Authenticator"}
                </Button>
              </div>
            </div>
          </form>
        )}

        {/* MODE 2: VERIFIKASI 6 DIGIT SAAT GANTI PERAN */}
        {mode === "verify" && (
          <form onSubmit={handleVerifyRoleSwitchSubmit} className="mt-4 flex flex-col gap-4">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Masukkan kode <strong className="text-foreground">6 digit</strong> yang sedang aktif pada ekstensi{" "}
              <strong className="text-foreground">Authenticator</strong> Anda untuk mengonfirmasi perpindahan peran ke{" "}
              <strong className="text-primary">{targetRoleLabel}</strong>.
            </p>

            <div>
              <Label className="text-xs font-semibold">Kode Authenticator (6 Digit)</Label>
              <Input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={6}
                autoFocus
                className="mt-1.5 text-center font-mono text-xl tracking-[0.4em] font-bold h-12"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                required
              />
            </div>

            <div className="flex items-center justify-between pt-1 gap-2">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setMode("confirm-reset");
                }}
                className="text-[11px] font-medium text-muted-foreground hover:text-primary hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw size={11} /> Pindai ulang QR baru
              </button>

              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting}>
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={otpCode.length !== 6 || submitting}>
                  {submitting ? "Memverifikasi…" : "Verifikasi & Ganti Peran"}
                </Button>
              </div>
            </div>
          </form>
        )}

        {/* MODE 3: KONFIRMASI KODE LAMA SEBELUM GENERATE QR BARU */}
        {mode === "confirm-reset" && (
          <form onSubmit={handleRequestResetQr} className="mt-4 flex flex-col gap-4">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Authenticator sudah aktif pada akun ini. Demi keamanan, masukkan{" "}
              <strong className="text-foreground">kode 6 digit saat ini</strong> sebelum membuat kode QR baru.
            </p>

            <div>
              <Label className="text-xs font-semibold">Kode Authenticator Saat Ini</Label>
              <Input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={6}
                autoFocus
                className="mt-1.5 text-center font-mono text-xl tracking-[0.4em] font-bold h-12"
                value={resetCurrentCode}
                onChange={(e) => setResetCurrentCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                required
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (targetRole) {
                    setErrorMsg(null);
                    setMode("verify");
                  } else {
                    onClose();
                  }
                }}
                disabled={loadingQr}
              >
                Kembali
              </Button>
              <Button type="submit" size="sm" disabled={resetCurrentCode.length !== 6 || loadingQr}>
                {loadingQr ? "Membuat QR…" : "Tampilkan QR Baru"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
}
