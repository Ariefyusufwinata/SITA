import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Bot, Loader2, Send } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { Button, Input } from "@/components/ui";
import { RichText } from "@/components/RichText";

interface InlineMsg {
  id: string;
  sender: "user" | "agent";
  text: string;
  engine?: "rules" | "ai";
  model?: string;
}

export function InlineCyraBox({
  contextSummary,
  quickPrompts,
  resetKey,
}: {
  contextSummary: string;
  quickPrompts: string[];
  resetKey: string;
}) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<InlineMsg[]>([]);

  useEffect(() => {
    setMessages([]);
    setInput("");
  }, [resetKey]);

  const chatMutation = useMutation({
    mutationFn: async (v: { text: string; mode: "auto" | "ai" }) => {
      const history = [
        { sender: "agent" as const, text: `Konteks hasil analisa saat ini:\n${contextSummary}` },
        ...messages.slice(-6).map((m) => ({ sender: m.sender, text: m.text })),
      ];
      const res = await apiFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: v.text,
          mode: v.mode,
          history,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal menghubungi CYRA");
      return data as { reply: string; engine: "rules" | "ai"; model?: string };
    },
    onSuccess: (data) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: "agent",
          text: data.reply,
          engine: data.engine,
          model: data.model,
        },
      ]);
    },
    onError: (err: Error) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          sender: "agent",
          text: `Maaf, gagal menghubungi CYRA: ${err.message}`,
          engine: "rules",
        },
      ]);
    },
  });

  const ask = (text: string, mode: "auto" | "ai" = "auto") => {
    const clean = text.trim();
    if (!clean || chatMutation.isPending) return;
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, sender: "user", text: clean }]);
    setInput("");
    chatMutation.mutate({ text: clean, mode });
  };

  return (
    <div className="rounded-lg border border-border border-l-4 border-l-primary bg-white p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="text-xs font-semibold text-primary flex items-center gap-1.5">
          <Bot size={15} /> Tanya CYRA Terkait Analisa Ini
        </div>
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-1.5 mb-2.5">
        {quickPrompts.map((q) => (
          <button
            key={q}
            type="button"
            disabled={chatMutation.isPending}
            onClick={() => ask(q, "ai")}
            className="rounded-full border border-border bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-foreground hover:border-primary hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Percakapan Lanjutan */}
      {messages.length > 0 && (
        <div className="space-y-2 max-h-56 overflow-y-auto mb-2.5 p-2.5 rounded-lg bg-slate-50 border border-border">
          {messages.map((m) => (
            <div key={m.id} className={`flex flex-col ${m.sender === "user" ? "items-end" : "items-start"}`}>
              <div
                className={`max-w-[92%] rounded-lg px-3 py-2 text-xs leading-relaxed ${
                  m.sender === "user"
                    ? "bg-primary text-white"
                    : "bg-white text-foreground border border-border"
                }`}
              >
                <RichText text={m.text} invert={m.sender === "user"} />
              </div>
            </div>
          ))}
          {chatMutation.isPending && (
            <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 size={12} className="animate-spin text-primary" /> CYRA sedang memproses…
            </div>
          )}
        </div>
      )}

      {/* Input Tanya Lanjut */}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          ask(input, "auto");
        }}
      >
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Tanya lebih lanjut terkait hasil analisa di atas…"
          className="h-8 text-xs"
          disabled={chatMutation.isPending}
        />
        <Button type="submit" size="sm" className="h-8 px-3 shrink-0" disabled={chatMutation.isPending || !input.trim()}>
          {chatMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
        </Button>
      </form>
    </div>
  );
}
