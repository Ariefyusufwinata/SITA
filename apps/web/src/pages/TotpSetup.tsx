import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { auth } from "@/lib/api";
import { useMe } from "@/components/Layout";
import { RoleSwitchAuthModal } from "@/components/RoleSwitchAuthModal";

/**
 * Gerbang wajib 2FA: ditampilkan setelah login apabila akun belum memiliki
 * Authenticator (TOTP). Pengguna tidak dapat masuk ke aplikasi sampai QR
 * dipindai dan kode 6 digit berhasil diverifikasi (atau keluar dari akun).
 */
export function TotpSetupPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: me } = useMe();

  useEffect(() => {
    if (!me) return;
    // Sinkronkan cache sesi agar guard router tidak memakai status TOTP yang basi.
    auth.setUser(me);
    if (me.authenticatorEnabled === false || me.totpEnabled) nav({ to: "/", replace: true });
  }, [me, nav]);

  const handleLogout = async () => {
    await auth.logout();
    qc.clear();
    nav({ to: "/login", replace: true });
  };

  return (
    <div className="min-h-screen bg-background">
      <RoleSwitchAuthModal
        open
        required
        targetRole={null}
        totpEnabled={Boolean(me?.totpEnabled)}
        onClose={() => nav({ to: "/", replace: true })}
        onLogout={handleLogout}
        onSuccess={() => qc.invalidateQueries({ queryKey: ["me"] })}
      />
    </div>
  );
}
