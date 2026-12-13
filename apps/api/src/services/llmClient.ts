export interface LlmChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmResult {
  ok: boolean;
  content: string;
  model: string;
  error?: string;
}

export function getLlmConfig() {
  const baseUrl = (process.env.LLM_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const apiKey = (process.env.LLM_API_KEY ?? "").trim();
  const modelId = (process.env.LLM_MODEL_ID ?? "").trim() || "glm-5.3";
  const routerModelId = (process.env.LLM_ROUTER_MODEL_ID ?? "").trim() || modelId;

  return {
    configured: Boolean(baseUrl && apiKey),
    baseUrl,
    apiKey,
    modelId,
    routerModelId,
  };
}

export async function callLlmChat(
  messages: LlmChatMessage[],
  options?: {
    useRouterModel?: boolean;
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }
): Promise<LlmResult> {
  const cfg = getLlmConfig();
  const model = options?.useRouterModel ? cfg.routerModelId : cfg.modelId;

  if (!cfg.configured) {
    return {
      ok: false,
      content: "",
      model,
      error: "LLM_BASE_URL atau LLM_API_KEY belum dikonfigurasi di .env",
    };
  }

  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: options?.temperature ?? 0.4,
        max_tokens: options?.maxTokens ?? 900,
      }),
      signal: AbortSignal.timeout(options?.timeoutMs ?? 25000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        ok: false,
        content: "",
        model,
        error: `LLM HTTP ${res.status}${errText ? `: ${errText.slice(0, 160)}` : ""}`,
      };
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | null };
      }>;
    };

    const content = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (!content) {
      return {
        ok: false,
        content: "",
        model,
        error: "Respons LLM kosong",
      };
    }

    return { ok: true, content, model };
  } catch (err) {
    return {
      ok: false,
      content: "",
      model,
      error: err instanceof Error ? err.message : "Koneksi ke LLM gagal",
    };
  }
}
