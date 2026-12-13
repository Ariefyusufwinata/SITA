import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { apiFetch, auth, type SessionProfile } from "@/lib/api";
import { Button, Card, CardContent, Input, Label } from "@/components/ui";

function postLoginPath(user: SessionProfile): string {
  return user.authenticatorEnabled === false || user.totpEnabled ? "/" : "/2fa";
}

export function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const session = await auth.ensureSession(true);
      if (session) {
        location.replace(postLoginPath(session));
        return;
      }
      if (!cancelled) setCheckingSession(false);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const authConfig = useQuery({
    queryKey: ["auth-config"],
    queryFn: async () => {
      const res = await apiFetch("/api/auth/config");
      if (!res.ok) return { devAuthEnabled: false };
      return res.json() as Promise<{ devAuthEnabled: boolean }>;
    },
  });

  const devAuthEnabled = Boolean(authConfig.data?.devAuthEnabled);

  const users = useQuery({
    queryKey: ["dev-users"],
    enabled: devAuthEnabled,
    queryFn: async () => {
      const res = await apiFetch("/api/auth/dev-users");
      if (!res.ok) return [];
      return res.json() as Promise<
        {
          id: string;
          name: string;
          username: string;
          email: string;
          nim: string | null;
          nip: string | null;
          roles: { code: any; label: string }[];
        }[]
      >;
    },
  });

  const devLogin = useMutation({
    mutationFn: async (v: { userId: string; role: any }) => {
      const res = await apiFetch("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal login");
      return data as { ok: boolean; user: SessionProfile };
    },
    onSuccess: (r) => {
      auth.setUser(r.user);
      location.href = postLoginPath(r.user);
    },
  });

  const credentialLogin = useMutation({
    mutationFn: async (v: { username: string; password: string }) => {
      const res = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal login");
      return data as { ok: boolean; user: SessionProfile };
    },
    onSuccess: (r) => {
      auth.setUser(r.user);
      location.href = postLoginPath(r.user);
    },
  });

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-3 text-center text-sm text-muted-foreground">
        Memeriksa sesi login…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background px-4 py-8 flex flex-col items-center justify-center">
      <div className="w-full max-w-sm flex flex-col gap-5">
        <div className="flex flex-col items-center text-center">
          <img
            src="/logo-icon.jpg"
            alt="Logo SITA"
            className="h-20 w-auto object-contain mb-3 mix-blend-multiply"
          />
          <h1 className="text-lg font-bold text-foreground tracking-tight">
            Sistem Integrasi Tracking Akademik
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Magister Cybersecurity &amp; Forensics
          </p>
        </div>

        <Card className="shadow-xs">
          <CardContent className="p-5 sm:p-6">
            <form
              className="flex flex-col gap-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                credentialLogin.mutate({ username, password });
              }}
            >
              <div>
                <Label className="text-xs font-medium text-muted-foreground">Username / NIM / NIP</Label>
                <Input
                  className="mt-1"
                  placeholder="Username, NIM, atau email"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9@._-]/g, ""))}
                  required
                />
              </div>

              <div>
                <Label className="text-xs font-medium text-muted-foreground">Password</Label>
                <div className="relative mt-1">
                  <Input
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    className="pr-10"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 rounded cursor-pointer"
                    aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                className="w-full mt-1 h-9"
                disabled={credentialLogin.isPending || devLogin.isPending}
              >
                {credentialLogin.isPending ? "Memproses…" : "Masuk"}
              </Button>
            </form>

            {(credentialLogin.error || devLogin.error) && (
              <p className="mt-3 text-xs text-destructive text-center font-medium">
                {credentialLogin.error?.message || devLogin.error?.message}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Quick Role Switcher hanya ditampilkan saat ENABLE_DEV_AUTH=true di environment development */}
        {devAuthEnabled && (
          <Card className="border-amber-200 shadow-xs">
            <CardContent className="flex flex-col gap-2.5 p-4">
              <div className="text-xs font-semibold text-foreground">Quick Role Switcher (Dev)</div>
              {users.isLoading && <p className="text-xs text-muted-foreground">Memuat akun…</p>}
              {users.error && <p className="text-xs text-destructive">Gagal memuat akun.</p>}
              {users.data?.map((u) => (
                <div key={u.id} className="rounded-lg border border-border p-2.5 bg-muted/30">
                  <div className="text-xs font-semibold text-foreground">{u.name}</div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    <span className="font-mono text-primary font-semibold">{u.username}</span>
                  </div>
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {u.roles.map((r) => (
                      <Button
                        key={r.code}
                        size="sm"
                        variant="outline"
                        className="text-[11px] h-6.5 px-2"
                        disabled={devLogin.isPending || credentialLogin.isPending}
                        onClick={() => devLogin.mutate({ userId: u.id, role: r.code })}
                      >
                        {r.label}
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
