import { useState, useRef, useEffect } from "react";
import { Check, ChevronDown, ShieldCheck } from "lucide-react";
import { ROLE_LABELS, type ROLE_CODES } from "@sita/shared";
import { useQueryClient } from "@tanstack/react-query";
import { auth } from "@/lib/api";
import { useMe } from "./Layout";
import { RoleSwitchAuthModal } from "./RoleSwitchAuthModal";

type Role = (typeof ROLE_CODES)[number];

export function RoleSwitcher({ fullWidth }: { fullWidth?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pendingRole, setPendingRole] = useState<Role | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const { data: me } = useMe();
  const qc = useQueryClient();

  const activeRole = (me?.role ?? auth.role) as Role;
  const serverRoles = ((me?.roles ?? auth.roles) || []) as Role[];
  const hasMultipleRoles = serverRoles.length > 1;
  const totpEnabled = Boolean(me?.totpEnabled ?? auth.totpEnabled);
  const authenticatorEnabled = me?.authenticatorEnabled ?? auth.authenticatorEnabled;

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

    // Saat Authenticator dimatikan, ganti peran langsung tanpa OTP.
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
  };

  return (
    <div className={`relative ${fullWidth ? "w-full" : ""}`} ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={!hasMultipleRoles}
        className={`inline-flex items-center justify-between gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all shadow-2xs ${
          hasMultipleRoles
            ? "border-border border-l-4 border-l-red-600 bg-white text-red-900 hover:bg-red-100 hover:border-red-300 cursor-pointer"
            : "border-border bg-slate-50 text-muted-foreground cursor-default"
        } ${fullWidth ? "w-full" : ""} ${open ? "ring-2 ring-red-200 border-primary" : ""}`}
        title={
          hasMultipleRoles
            ? authenticatorEnabled
              ? "Klik untuk ganti peran aktif (dilindungi kode Authenticator)"
              : "Klik untuk ganti peran aktif"
            : "Akun ini hanya memiliki 1 peran"
        }
      >
        <div className="flex items-center gap-1.5 truncate">
          <ShieldCheck size={13} className="text-primary shrink-0" />
          <span className="truncate">
            <strong className="text-primary font-bold">{ROLE_LABELS[activeRole] ?? activeRole}</strong>
          </span>
        </div>
        {hasMultipleRoles && (
          <ChevronDown size={14} className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        )}
      </button>

      {open && hasMultipleRoles && (
        <div
          className={`absolute z-50 mt-2 rounded-xl border border-border bg-white shadow-xl overflow-hidden ${
            fullWidth ? "left-0 right-0 w-full" : "right-0 w-72 sm:w-80"
          }`}
        >
          <div className="p-2 space-y-1">
            {serverRoles.map((r) => {
              const isCurrent = r === activeRole;
              return (
                <button
                  key={r}
                  type="button"
                  disabled={isCurrent}
                  onClick={() => handleSelectRole(r)}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-xs transition-all ${
                    isCurrent
                      ? "bg-primary text-white font-bold shadow-2xs"
                      : "hover:bg-muted text-foreground border border-transparent hover:border-border cursor-pointer font-medium"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {isCurrent ? (
                      <Check size={15} className="shrink-0 text-white" />
                    ) : (
                      <div className="h-2 w-2 rounded-full bg-border shrink-0" />
                    )}
                    <span>{ROLE_LABELS[r] ?? r}</span>
                  </div>

                  {isCurrent ? (
                    <span className="text-[10px] bg-red-800 px-2 py-0.5 rounded-full font-semibold">Aktif</span>
                  ) : (
                    <span className="text-[11px] text-primary font-semibold hover:underline">{authenticatorEnabled ? "OTP ➜" : "Pilih"}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <RoleSwitchAuthModal
        open={Boolean(pendingRole)}
        targetRole={pendingRole}
        totpEnabled={totpEnabled}
        onClose={() => setPendingRole(null)}
        onSuccess={() => qc.invalidateQueries({ queryKey: ["me"] })}
      />
    </div>
  );
}
