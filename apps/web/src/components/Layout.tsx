import { useEffect, useState } from "react";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Bot, ClipboardCheck, Compass, FileCode2, GraduationCap, LayoutDashboard, LogOut, Presentation, X } from "lucide-react";
import { ROLE_LABELS, type ROLE_CODES } from "@sita/shared";
import { auth, client, unwrap } from "@/lib/api";
import { Button } from "./ui";
import { NotificationBell } from "./NotificationBell";
import { RoleSwitcher } from "./RoleSwitcher";
import { UserProfile } from "./UserProfile";

type Role = (typeof ROLE_CODES)[number];

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => unwrap(client.api.auth.me.$get()) });
}

export function Layout() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (me) {
      auth.setUser(me);
    }
  }, [me]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  // Peran otoritatif diambil dari sesi server (/api/auth/me), bukan localStorage
  const role: Role | null = me?.role ?? auth.role;
  const isSuperAdmin = role === "ADMIN_TI";
  const canViewTheses =
    role === "PEMBIMBING" ||
    role === "KOORDINATOR" ||
    role === "KEPALA_PRODI" ||
    role === "ADMIN_PRODI" ||
    isSuperAdmin;

  const items = [
    { to: "/", label: "Dashboard", icon: LayoutDashboard, show: true },
    { to: "/topik", label: role === "MAHASISWA" ? "Proposal & Topik" : "Katalog Topik Riset", icon: Compass, show: true },
    { to: "/tesis", label: "Data Tesis", icon: GraduationCap, show: canViewTheses },
    { to: "/logbook", label: "Logbook Bimbingan", icon: BookOpen, show: role === "MAHASISWA" || isSuperAdmin },
    { to: "/validasi", label: "Antrean Bimbingan", icon: ClipboardCheck, show: role === "PEMBIMBING" || role === "KOORDINATOR" || role === "KEPALA_PRODI" || isSuperAdmin },
    { to: "/seminar", label: role === "MAHASISWA" ? "Seminar Proposal" : role === "PENGUJI" ? "Penilaian Seminar" : "Seminar Proposal", icon: Presentation, show: true },
    { to: "/dokumen", label: "Dokumen", icon: FileCode2, show: true },
    { to: "/cyra", label: "Tanya CYRA", icon: Bot, show: true },
  ] as const;

  const handleLogout = async () => {
    await auth.logout();
    qc.clear();
    nav({ to: "/login" });
  };

  const navLinkClass =
    "flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-muted hover:text-foreground [&.active]:bg-primary [&.active]:text-primary-foreground [&.active]:shadow-xs";

  return (
    <div className="flex min-h-screen flex-col md:flex-row bg-background">
      {/* Sidebar Desktop */}
      <aside className="hidden md:flex md:sticky md:top-0 md:h-screen w-64 shrink-0 flex-col border-r border-border bg-card p-4">
        <div className="mb-6 flex items-center gap-3 px-2 pt-1">
          <img src="/logo-icon.jpg" alt="Logo SITA" className="h-9 w-9 object-contain mix-blend-multiply" />
          <div className="min-w-0">
            <div className="text-base font-bold text-primary leading-tight tracking-tight">SITA</div>
            <div className="text-[11px] text-muted-foreground leading-tight truncate">Cybersecurity & Forensics</div>
          </div>
        </div>

        <nav className="flex flex-col gap-1 flex-1 overflow-y-auto">
          {items.filter((i) => i.show).map((i) => (
            <Link key={i.to} to={i.to} activeOptions={{ exact: i.to === "/" }} className={navLinkClass}>
              <i.icon size={17} className="shrink-0" />
              <span className="truncate">{i.label}</span>
            </Link>
          ))}
        </nav>

        {role && (
          <div className="mt-4 pt-3 border-t border-border px-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Peran Aktif</div>
            <div className="text-xs font-semibold text-foreground mt-0.5 truncate">
              {ROLE_LABELS[role] ?? role}
            </div>
          </div>
        )}
      </aside>

      {/* Mobile Drawer Overlay (Animated Slide + Backdrop Fade) */}
      <div
        className={`fixed inset-0 z-50 flex md:hidden transition-all duration-300 ${
          mobileMenuOpen ? "pointer-events-auto visible" : "pointer-events-none invisible"
        }`}
        aria-hidden={!mobileMenuOpen}
      >
        <div
          className={`fixed inset-0 bg-black/40 transition-opacity duration-300 ease-out ${
            mobileMenuOpen ? "opacity-100" : "opacity-0"
          }`}
          onClick={() => setMobileMenuOpen(false)}
        />
        <div
          className={`relative flex w-4/5 max-w-xs flex-1 flex-col bg-card p-4 shadow-xl transition-transform duration-300 ease-out ${
            mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <div className="flex items-center justify-between border-b border-border pb-3 mb-4">
            <div className="flex items-center gap-2.5">
              <img src="/logo-icon.jpg" alt="Logo SITA" className="h-8 w-8 object-contain mix-blend-multiply" />
              <div>
                <div className="font-bold text-primary text-sm leading-tight">SITA</div>
                <div className="text-[10px] text-muted-foreground leading-tight">Tracking Akademik</div>
              </div>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setMobileMenuOpen(false)} aria-label="Tutup menu">
              <X size={20} />
            </Button>
          </div>
          <nav className="flex flex-col gap-1 flex-1 overflow-y-auto">
            {items.filter((i) => i.show).map((i) => (
              <Link
                key={i.to}
                to={i.to}
                activeOptions={{ exact: i.to === "/" }}
                onClick={() => setMobileMenuOpen(false)}
                className={navLinkClass}
              >
                <i.icon size={18} className="shrink-0" />
                <span>{i.label}</span>
              </Link>
            ))}
          </nav>
          <div className="border-t border-border pt-4 flex flex-col gap-3">
            <div>
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider block mb-1.5 px-1">Ganti Peran:</span>
              <RoleSwitcher fullWidth />
            </div>
            <Button
              variant="destructive"
              className="w-full justify-center text-xs font-semibold"
              onClick={handleLogout}
            >
              <LogOut size={14} /> Keluar
            </Button>
          </div>
        </div>
      </div>

      {/* Main Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Responsive Sticky Header */}
        <header className="sticky top-0 z-30 flex h-14 sm:h-16 items-center justify-between border-b border-border bg-card px-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden relative"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={mobileMenuOpen ? "Tutup menu" : "Buka menu"}
              aria-expanded={mobileMenuOpen}
            >
              <span className="relative flex h-4 w-5 flex-col items-center justify-between" aria-hidden="true">
                <span
                  className={`block h-0.5 w-5 rounded-full bg-current transition-all duration-300 ease-out origin-center ${
                    mobileMenuOpen ? "translate-y-[7px] rotate-45" : ""
                  }`}
                />
                <span
                  className={`block h-0.5 w-5 rounded-full bg-current transition-all duration-200 ease-out ${
                    mobileMenuOpen ? "opacity-0 scale-x-0" : "opacity-100 scale-x-100"
                  }`}
                />
                <span
                  className={`block h-0.5 w-5 rounded-full bg-current transition-all duration-300 ease-out origin-center ${
                    mobileMenuOpen ? "-translate-y-[7px] -rotate-45" : ""
                  }`}
                />
              </span>
            </Button>
            <div className="flex items-center gap-2 md:hidden">
              <img src="/logo-icon.jpg" alt="Logo SITA" className="h-7 w-7 rounded object-contain" />
              <span className="font-bold text-sm text-primary">SITA</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <NotificationBell />
            <UserProfile onLogout={handleLogout} />
          </div>
        </header>

        {/* Content Body */}
        <main className="flex-1 p-4 sm:p-5 lg:p-6 overflow-x-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
