import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { auth } from "@/lib/api";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from "@/components/ui";

export function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [checkingSession, setCheckingSession] = useState(() => Boolean(auth.token));

  useEffect(() => {
    const token = auth.token;
    if (!token) return;

    let cancelled = false;
    (async () => {
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (auth.role) headers["X-User-Role"] = auth.role;
        const res = await fetch("/api/auth/me", { headers });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403 || res.status === 404) {
            auth.clear();
          }
          if (!cancelled) setCheckingSession(false);
          return;
        }
        const me = (await res.json()) as { role?: string; roles?: string[] };
        const hasValidRoles = auth.ensureRoles(me.roles, me.role);
        if (hasValidRoles && auth.roles.length > 0 && auth.activeRole) {
          location.replace("/");
          return;
        }
        auth.clear();
      } catch {
        // Jika API gagal dihubungi, tetap tampilkan halaman login
      }
      if (!cancelled) setCheckingSession(false);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const users = useQuery({
    queryKey: ["dev-users"],
    queryFn: async () => {
      const res = await fetch("/api/auth/dev-users");
      return res.json() as Promise<
        {
          id: string;
          name: string;
          username: string;
          email: string;
          defaultPassword?: string;
          nim: string | null;
          nip: string | null;
          roles: { code: any; label: string }[];
        }[]
      >;
    },
  });

  const devLogin = useMutation({
    mutationFn: async (v: { userId: string; role: any }) => {
      const res = await fetch("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Gagal login");
      return data;
    },
    onSuccess: (r) => {
      auth.set(r.token, r.user.roles ?? [r.user.role], r.user.role);
      location.href = "/";
    },
  });

  const credentialLogin = useMutation({
    mutationFn: async (v: { username: string; password: string }) => {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Gagal login");
      return data;
    },
    onSuccess: (r) => {
      auth.set(r.token, r.user.roles ?? [r.user.role], r.user.role);
      location.href = "/";
    },
  });

  if (checkingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center px-3 text-center text-sm text-muted-foreground">
        Memeriksa sesi login…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl px-3 pb-8 sm:px-6">
      <div className="min-h-screen flex flex-col justify-center py-8">
        <div className="mb-6 flex flex-col items-center text-center">
          <img src="/logo-icon.jpg" alt="Logo SITA" className="h-16 sm:h-24 w-auto max-w-full object-contain mb-3" />
          <h1 className="text-xl sm:text-2xl font-bold text-primary tracking-tight">Sistem Integrasi Tracking Akademik</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">Magister Cybersecurity & Digital Forensics</p>
        </div>

        {/* Login Form dengan Username & Password */}
        <Card className="shadow-xs">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base sm:text-lg">Login Akun</CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-2">
            <form
              className="flex flex-col gap-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                credentialLogin.mutate({ username, password });
              }}
            >
              <div>
                <Label className="text-xs sm:text-sm">Username</Label>
                <Input
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z]/g, ""))}
                  required
                />
              </div>

              <div>
                <Label className="text-xs sm:text-sm">Password</Label>
                <Input
                  type="password"
                  className="mt-1"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>

              <Button type="submit" className="w-full mt-2" disabled={credentialLogin.isPending || devLogin.isPending}>
                {credentialLogin.isPending ? "Memproses…" : "Masuk"}
              </Button>
            </form>

            {credentialLogin.error && (
              <p className="mt-3 text-xs sm:text-sm text-destructive">{credentialLogin.error.message}</p>
            )}
            {devLogin.error && (
              <p className="mt-3 text-xs sm:text-sm text-destructive">{devLogin.error.message}</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-col gap-6 pt-12 pb-8">
        {/* Quick Role Switcher */}
        <Card className="shadow-xs">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base sm:text-lg">Quick Role Switcher</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 p-4 sm:p-5 pt-2">
            {users.isLoading && <p className="text-xs sm:text-sm text-muted-foreground">Memuat akun…</p>}
            {users.error && <p className="text-xs sm:text-sm text-destructive">Gagal memuat akun. Pastikan API berjalan.</p>}
            {users.data?.map((u) => (
              <div key={u.id} className="rounded-lg border border-border p-3 bg-muted/20">
                <div className="text-sm font-semibold text-foreground">{u.name}</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  Username: <span className="font-mono text-primary font-semibold">{u.username}</span>
                </div>
                {u.defaultPassword && (
                  <div className="text-xs text-muted-foreground">
                    Password: <span className="font-mono text-foreground">{u.defaultPassword}</span>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5 sm:gap-2 mt-2">
                  {u.roles.map((r) => (
                    <Button
                      key={r.code}
                      size="sm"
                      variant="outline"
                      className="text-xs h-7.5 px-2.5"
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
      </div>
    </div>
  );
}
