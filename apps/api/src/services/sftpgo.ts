import path from "node:path";

export class InvalidRemotePathError extends Error {
  constructor(msg = "Path tidak valid: traversal direktori tidak diizinkan") {
    super(msg);
    this.name = "InvalidRemotePathError";
  }
}

const getConfig = () => {
  const url = (process.env.SFTPGO_URL ?? "").replace(/\/+$/, "");
  const user = process.env.SFTPGO_USER ?? "";
  const password = process.env.SFTPGO_PASSWORD ?? "";
  return { url, user, password };
};

export function isSftpGoConfigured(): boolean {
  const { url, user, password } = getConfig();
  return Boolean(url && user && password);
}

let cachedToken: { key: string; token: string; expiresAt: number } | null = null;

async function getUserToken(forceRefresh = false): Promise<string> {
  const { url, user, password } = getConfig();
  if (!url || !user || !password) {
    throw new Error("Konfigurasi SFTPGO_URL, SFTPGO_USER, atau SFTPGO_PASSWORD belum diisi");
  }

  const key = `${url}|${user}|${password}`;
  const now = Date.now();
  if (!forceRefresh && cachedToken && cachedToken.key === key && cachedToken.expiresAt - 60_000 > now) {
    return cachedToken.token;
  }

  const basic = Buffer.from(`${user}:${password}`).toString("base64");
  const res = await fetch(`${url}/api/v2/user/token`, {
    method: "GET",
    headers: { Authorization: `Basic ${basic}` },
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gagal autentikasi ke SFTPGo (${res.status}): ${text}`);
  }

  const data = (await res.json()) as { access_token: string; expires_at?: string };
  const expiresAt = data.expires_at ? Date.parse(data.expires_at) : now + 10 * 60_000;
  cachedToken = { key, token: data.access_token, expiresAt: Number.isNaN(expiresAt) ? now + 10 * 60_000 : expiresAt };
  return cachedToken.token;
}

async function sftpgoFetch(pathAndQuery: string, init: RequestInit = {}, retryAuth = true): Promise<Response> {
  const { url } = getConfig();
  const token = await getUserToken(!retryAuth);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);

  const res = await fetch(`${url}${pathAndQuery}`, { ...init, headers });
  if ((res.status === 401 || res.status === 403) && retryAuth) {
    cachedToken = null;
    return sftpgoFetch(pathAndQuery, init, false);
  }
  return res;
}

export function normalizeRemotePath(remotePathOrUrl: string): string {
  let raw = remotePathOrUrl.trim();
  if (raw.includes("\0")) {
    throw new InvalidRemotePathError("Path tidak boleh mengandung karakter null");
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const qPath = parsed.searchParams.get("path");
      raw = qPath ?? parsed.pathname;
    } catch {
      throw new InvalidRemotePathError("Format URL storage tidak valid");
    }
  }

  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new InvalidRemotePathError("Encoding path tidak valid");
  }

  const slashUnified = decoded.replace(/\\/g, "/");
  const segments = slashUnified.split("/").filter(Boolean);
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    throw new InvalidRemotePathError();
  }

  const normalized = path.posix.normalize("/" + segments.join("/"));
  if (!normalized.startsWith("/") || normalized.includes("..")) {
    throw new InvalidRemotePathError();
  }
  return normalized;
}

export function buildSftpGoFileUrl(remotePath: string): string {
  const { url } = getConfig();
  const cleanPath = normalizeRemotePath(remotePath);
  return `${url}/api/v2/user/files?path=${encodeURIComponent(cleanPath)}`;
}

export async function uploadToSftpGo(remotePath: string, data: Uint8Array): Promise<void> {
  const cleanPath = normalizeRemotePath(remotePath);
  const res = await sftpgoFetch(
    `/api/v2/user/files/upload?path=${encodeURIComponent(cleanPath)}&mkdir_parents=true`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.from(data),
    }
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gagal upload ke SFTPGo (${res.status}): ${text}`);
  }
}

export async function downloadFromSftpGo(remotePath: string): Promise<{
  body: ArrayBuffer;
  contentType: string;
}> {
  const cleanPath = normalizeRemotePath(remotePath);
  const res = await sftpgoFetch(`/api/v2/user/files?path=${encodeURIComponent(cleanPath)}&inline=true`, {
    method: "GET",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gagal mengunduh dari SFTPGo (${res.status}): ${text}`);
  }

  return {
    body: await res.arrayBuffer(),
    contentType: res.headers.get("content-type") ?? "application/octet-stream",
  };
}

export async function deleteFromSftpGo(remotePath: string): Promise<void> {
  const cleanPath = normalizeRemotePath(remotePath);
  const res = await sftpgoFetch(`/api/v2/user/files?path=${encodeURIComponent(cleanPath)}`, {
    method: "DELETE",
  });

  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gagal menghapus file di SFTPGo (${res.status}): ${text}`);
  }
}

export interface SftpGoDirEntry {
  name: string;
  size: number;
  mode: number;
  last_modified: string;
  is_dir?: boolean;
}

export async function listSftpGoDir(dirPath = "/"): Promise<SftpGoDirEntry[]> {
  const cleanPath = normalizeRemotePath(dirPath);
  const res = await sftpgoFetch(`/api/v2/user/dirs?path=${encodeURIComponent(cleanPath)}`, {
    method: "GET",
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gagal membaca direktori SFTPGo (${res.status}): ${text}`);
  }

  const data = (await res.json()) as SftpGoDirEntry[];
  return Array.isArray(data) ? data : [];
}
