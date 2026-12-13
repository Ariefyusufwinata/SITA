import { createRootRoute, createRoute, createRouter, redirect, Outlet } from "@tanstack/react-router";
import type { ROLE_CODES } from "@sita/shared";
import { auth } from "./lib/api";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/Login";
import { TotpSetupPage } from "./pages/TotpSetup";
import { DashboardPage } from "./pages/Dashboard";
import { ThesisPage } from "./pages/Thesis";
import { TopicsPage } from "./pages/Topics";
import { LogbookListPage } from "./pages/LogbookList";
import { LogbookFormPage } from "./pages/LogbookForm";
import { ValidationQueuePage } from "./pages/ValidationQueue";
import { SeminarPage } from "./pages/Seminar";
import { DocumentsPage } from "./pages/Documents";
import { CyraPage } from "./pages/Cyra";

type Role = (typeof ROLE_CODES)[number];

const needLogin = async () => {
  const session = await auth.ensureSession();
  if (!session) throw redirect({ to: "/login" });
  return session;
};

/** Semua halaman aplikasi mewajibkan Authenticator (TOTP) sudah aktif. */
const needTotpEnrollment = async () => {
  const session = await needLogin();
  if (session.authenticatorEnabled === false) return session;
  if (!session.totpEnabled) throw redirect({ to: "/2fa" });
  return session;
};

/** Halaman setup 2FA hanya untuk akun yang belum mengaktifkan Authenticator. */
const needTotpSetup = async () => {
  const session = await needLogin();
  if (session.authenticatorEnabled === false) throw redirect({ to: "/" });
  if (session.totpEnabled) throw redirect({ to: "/" });
  return session;
};

const needRole = (...roles: Role[]) => async () => {
  const session = await needTotpEnrollment();
  const r = session.role;
  if (!r || (r !== "ADMIN_TI" && !roles.includes(r))) {
    throw redirect({ to: "/" });
  }
};

const root = createRootRoute({ component: Outlet });
const login = createRoute({ getParentRoute: () => root, path: "/login", component: LoginPage });
const totpSetup = createRoute({
  getParentRoute: () => root,
  path: "/2fa",
  beforeLoad: needTotpSetup,
  component: TotpSetupPage,
});
const shell = createRoute({ getParentRoute: () => root, id: "shell", beforeLoad: needTotpEnrollment, component: Layout });
const index = createRoute({ getParentRoute: () => shell, path: "/", component: DashboardPage });
const topics = createRoute({ getParentRoute: () => shell, path: "/topik", component: TopicsPage });
const thesis = createRoute({ getParentRoute: () => shell, path: "/tesis", component: ThesisPage });
const logbooks = createRoute({ getParentRoute: () => shell, path: "/logbook", beforeLoad: needRole("MAHASISWA"), component: LogbookListPage });
const logbookNew = createRoute({ getParentRoute: () => shell, path: "/logbook/baru", beforeLoad: needRole("MAHASISWA"), component: LogbookFormPage });
const logbookEdit = createRoute({ getParentRoute: () => shell, path: "/logbook/$logbookId/edit", beforeLoad: needRole("MAHASISWA"), component: LogbookFormPage });
const queue = createRoute({ getParentRoute: () => shell, path: "/validasi", beforeLoad: needRole("PEMBIMBING", "KOORDINATOR", "KEPALA_PRODI"), component: ValidationQueuePage });
const seminar = createRoute({ getParentRoute: () => shell, path: "/seminar", component: SeminarPage });
const documents = createRoute({ getParentRoute: () => shell, path: "/dokumen", component: DocumentsPage });
const cyra = createRoute({ getParentRoute: () => shell, path: "/cyra", component: CyraPage });

const routeTree = root.addChildren([
  login,
  totpSetup,
  shell.addChildren([index, topics, thesis, logbooks, logbookNew, logbookEdit, queue, seminar, documents, cyra]),
]);
export const router = createRouter({ routeTree });
declare module "@tanstack/react-router" { interface Register { router: typeof router } }
export { logbookEdit };
