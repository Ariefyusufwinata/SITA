import { Hono } from "hono";
import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { swaggerUI } from "@hono/swagger-ui";
import { openApiSpec } from "./openapi";
import { authenticate, requireRole } from "./middleware/auth";
import {
  payloadEncryptionMiddleware,
  rpcGatewayHandler,
  setRpcDispatcher,
} from "./middleware/payloadCrypto";
import { isTrustedOrigin } from "./middleware/rateLimit";
import type { Env } from "./lib";
import { authRoutes } from "./routes/auth";
import { dashboardRoutes } from "./routes/dashboard";
import { thesisRoutes } from "./routes/thesis";
import { logbookRoutes } from "./routes/logbooks";
import { evaluationRoutes } from "./routes/evaluations";
import { notificationRoutes } from "./routes/notifications";
import { topicRoutes } from "./routes/topics";
import { seminarRoutes } from "./routes/seminars";
import { documentRoutes } from "./routes/documents";
import { chatRoutes } from "./routes/chat";

const isProd = process.env.NODE_ENV === "production";
const swaggerPublic = !isProd || process.env.ENABLE_SWAGGER === "true";

const adminOnlyMiddleware = requireRole("ADMIN_TI");
const swaggerGuard = createMiddleware<Env>(async (c, next) => {
  if (swaggerPublic) {
    await next();
    return;
  }
  return authenticate(c, async () => {
    await adminOnlyMiddleware(c, next);
  });
});

const app = new Hono()
  .use(logger())
  .use(
    secureHeaders({
      xFrameOptions: "SAMEORIGIN",
      xContentTypeOptions: "nosniff",
      referrerPolicy: "strict-origin-when-cross-origin",
    })
  )
  .use(
    "/api/*",
    cors({
      origin: (origin, c) => {
        if (!origin) return null;
        return isTrustedOrigin(c, origin) ? origin : null;
      },
      credentials: true,
      allowHeaders: ["Authorization", "Content-Type", "X-Requested-With"],
      exposeHeaders: ["Content-Disposition", "Retry-After"],
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    })
  )
  .use("/api/*", payloadEncryptionMiddleware)
  .post("/api/_rpc", rpcGatewayHandler)
  .get("/", (c) =>
    c.json({
      name: "SITA (Sistem Integrasi Tracking Akademik) API",
      status: "running",
      securityLevel: 2,
      health: "/api/health",
    })
  )
  .get("/api/health", (c) => c.json({ ok: true }))
  .get("/api/openapi.json", swaggerGuard, (c) => c.json(openApiSpec))
  .get("/api/docs", swaggerGuard, swaggerUI({ url: "/api/openapi.json" }))
  .get("/docs", swaggerGuard, swaggerUI({ url: "/api/openapi.json" }))
  .route("/api/auth", authRoutes)
  .route("/api/dashboard", dashboardRoutes)
  .route("/api/thesis", thesisRoutes)
  .route("/api/logbooks", logbookRoutes)
  .route("/api/evaluations", evaluationRoutes)
  .route("/api/notifications", notificationRoutes)
  .route("/api/topics", topicRoutes)
  .route("/api/seminars", seminarRoutes)
  .route("/api/documents", documentRoutes)
  .route("/api/chat", chatRoutes);

// Dispatcher in-process: gateway /api/_rpc meneruskan request ke route Hono asli
// tanpa keluar dari proses (mirip SSR / Server Actions).
setRpcDispatcher(async (req) => app.fetch(req));

export type AppType = typeof app;
export default app;
