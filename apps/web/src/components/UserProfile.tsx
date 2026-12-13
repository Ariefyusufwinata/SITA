import { useState, useRef, useEffect } from "react";
import { Check, ChevronDown, LogOut, QrCode, Shield, ShieldCheck, ShieldOff } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ROLE_LABELS, type ROLE_CODES } from "@sita/shared";
import { apiFetch, auth } from "@/lib/api";
import { useMe } from "./Layout";
import { RoleSwitchAuthModal } from "./RoleSwitchAuthModal";
import { Button, Input } from "./ui";

type Role = (typeof ROLE_CODES)[number];

function getInitials(name?: string) {
  if (!name) return "U";
  const clean = name.replace(/^(Dr\.|Prof\.|Ir\.|Drs\.|H\.|Hj\.)\s*/gi, "").replace(/,.*$/, "").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function UserProfile({ onLogout }: { onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [pendingRole, setPendingRole] = useState<Role | null>(null);
  const [disableConfirmOpen, setDisableConfirmOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const { data: me } = useMe();
  const qc = useQueryClient();

  const disable2faMutation = useMutation({
    mutationFn: async (password: string) => {
      const res = await apiFetch("/api/auth/totp/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal mematikan 2FA");
      return data as { ok: boolean; totpEnabled: boolean };
    },
    onSuccess: () => {
      if (me) {
        auth.setUser({ ...me, totpEnabled: false });
      }
      qc.invalidateQueries({ queryKey: ["me"] });
      setDisableConfirmOpen(false);
      setDisablePassword("");
    },
  });

  const activeRole = (me?.role ?? auth.role) as Role | null;
  const serverRoles = ((me?.roles ?? auth.roles) || []) as Role[];
  const totpEnabled = Boolean(me?.totpEnabled ?? auth.totpEnabled);
  const authenticatorEnabled = me?.authenticatorEnabled ?? auth.authenticatorEnabled;
  const initials = getInitials(me?.name);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [open]);

  const handleSelectRole = async (targetRole: Role) => {
    if (targetRole === activeRole) return;
    setOpen(false);

    // Saat Authenticator dimatikan, ganti peran langsung tanpa modal OTP.
    if (!authenticatorEnabled) {
      try {
        await auth.switchRole(targetRole, "");
        qc.invalidateQueries({ queryKey: ["me"] });
        window.location.href = "/";
      } catch (err: any) {
        window.alert(err?.message ?? "Gagal mengganti peran");
      }
      return;
    }

    setPendingRole(targetRole);
    setAuthModalOpen(true);
  };

  const handleOpenAuthenticatorSetup = () => {
    setOpen(false);
    setPendingRole(null);
    setAuthModalOpen(true);
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-2 rounded-lg border border-border bg-white p-1 sm:px-2.5 sm:py-1.5 hover:bg-muted hover:border-border transition-all cursor-pointer shadow-2xs ${
          open ? "ring-2 ring-red-200 border-primary" : ""
        }`}
        title="Klik untuk membuka menu profil, Authenticator 2FA, & ganti peran"
      >
        <div className="flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-full bg-primary text-white font-bold text-xs sm:text-sm">
          {initials}
        </div>
        <div className="hidden sm:flex flex-col text-left leading-tight max-w-[130px] lg:max-w-[160px]">
          <span className="text-xs font-semibold text-foreground truncate">{me?.name ?? "Pengguna"}</span>
          <span className="text-[10px] text-muted-foreground truncate font-medium">
            {activeRole ? (ROLE_LABELS[activeRole] ?? activeRole) : "—"}
          </span>
        </div>
        <ChevronDown size={14} className={`text-muted-foreground transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-72 sm:w-80 rounded-xl border border-border bg-white p-4 shadow-xl z-50 animate-in fade-in zoom-in-95 duration-150">
          <div className="flex items-center gap-3 pb-3 border-b border-border">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground font-bold text-sm shadow-xs">
              {initials}
            </div>
            <div className="flex flex-col min-w-0">
              <div className="text-sm font-bold text-foreground truncate" title={me?.name}>
                {me?.name ?? "Pengguna"}
              </div>
              <div
                className="text-xs text-muted-foreground truncate"
                title={me?.email ?? (me?.nim ? `NIM: ${me.nim}` : me?.nip ? `NIP: ${me.nip}` : "user@sita.ac.id")}
              >
                {me?.email ?? (me?.nim ? `NIM: ${me.nim}` : me?.nip ? `NIP: ${me.nip}` : "user@sita.ac.id")}
              </div>
            </div>
          </div>

          {authenticatorEnabled && (
            <div className="py-2.5 border-b border-border space-y-2">
              <button
                type="button"
                onClick={handleOpenAuthenticatorSetup}
                className="flex w-full items-center justify-between rounded-lg border border-border bg-slate-50 px-3 py-2 text-xs hover:bg-muted transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2 font-medium text-foreground">
                  {totpEnabled ? (
                    <ShieldCheck size={15} className="text-emerald-600 shrink-0" />
                  ) : (
                    <QrCode size={15} className="text-amber-600 shrink-0" />
                  )}
                  <span>Authenticator (2FA)</span>
                </div>
                {totpEnabled ? (
                  <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                    Aktif
                  </span>
                ) : (
                  <span className="rounded-full bg-slate-600 px-2 py-0.5 text-[10px] font-bold text-white">
                    Nonaktif
                  </span>
                )}
              </button>

              {totpEnabled && !disableConfirmOpen && (
                <button
                  type="button"
                  onClick={() => {
                    disable2faMutation.reset();
                    setDisablePassword("");
                    setDisableConfirmOpen(true);
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-600 bg-white px-3 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer"
                >
                  <ShieldOff size={13} /> Matikan 2FA Akun Ini
                </button>
              )}

              {totpEnabled && disableConfirmOpen && (
                <form
                  className="rounded-lg border border-border bg-slate-50 p-2.5 space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    disable2faMutation.mutate(disablePassword);
                  }}
                >
                  <div className="text-[11px] font-semibold text-foreground">
                    Konfirmasi Password untuk Matikan 2FA
                  </div>
                  <Input
                    type="password"
                    placeholder="Password akun saat ini"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className="h-8 text-xs"
                    required
                  />
                  {disable2faMutation.isError && (
                    <div className="text-[11px] font-medium text-destructive">{disable2faMutation.error.message}</div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 flex-1 text-[11px]"
                      disabled={disable2faMutation.isPending}
                      onClick={() => setDisableConfirmOpen(false)}
                    >
                      Batal
                    </Button>
                    <Button
                      type="submit"
                      variant="destructive"
                      size="sm"
                      className="h-7 flex-1 text-[11px]"
                      disabled={disable2faMutation.isPending}
                    >
                      {disable2faMutation.isPending ? "Memproses…" : "Matikan 2FA"}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Daftar Peran Akun (Dilindungi TOTP Authenticator) */}
          <div className="py-3">
            <div className="flex items-center justify-between mb-2 px-1">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                <Shield size={13} className="text-primary" /> Peran Akun {authenticatorEnabled ? "(2FA OTP)" : ""}
              </span>
            </div>

            <div className="space-y-1 max-h-52 overflow-y-auto pr-0.5">
              {serverRoles.map((r) => {
                const isCurrent = r === activeRole;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => handleSelectRole(r)}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs transition-all ${
                      isCurrent
                        ? "bg-primary text-primary-foreground font-bold shadow-2xs"
                        : "hover:bg-muted text-foreground border border-transparent hover:border-border cursor-pointer font-medium"
                    }`}
                  >
                    <div className="flex items-center gap-2 truncate">
                      {isCurrent ? (
                        <Check size={14} className="shrink-0 text-primary-foreground" />
                      ) : (
                        <div className="h-2 w-2 rounded-full bg-border shrink-0" />
                      )}
                      <span className="truncate">{ROLE_LABELS[r] ?? r}</span>
                    </div>

                    {isCurrent ? (
                      <span className="text-[10px] bg-red-800 px-2 py-0.5 rounded font-semibold shrink-0">Aktif</span>
                    ) : (
                      <span className="text-[11px] text-primary font-semibold hover:underline shrink-0">{authenticatorEnabled ? "Pilih (OTP)" : "Pilih"}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-2.5 border-t border-border">
            <Button
              variant="destructive"
              className="w-full justify-center gap-2 text-xs font-semibold bg-red-600 hover:bg-red-700 active:bg-red-800 text-white shadow-sm cursor-pointer py-2 rounded-lg transition-colors"
              onClick={() => {
                setOpen(false);
                onLogout();
              }}
            >
              <LogOut size={14} /> Keluar dari Akun
            </Button>
          </div>
        </div>
      )}

      <RoleSwitchAuthModal
        open={authModalOpen}
        targetRole={pendingRole}
        totpEnabled={totpEnabled}
        onClose={() => {
          setAuthModalOpen(false);
          setPendingRole(null);
        }}
        onSuccess={() => qc.invalidateQueries({ queryKey: ["me"] })}
      />
    </div>
  );
}
