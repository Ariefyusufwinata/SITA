import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Bot, Loader2, Send, Sparkles } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { Button, Card, Input } from "@/components/ui";
import { RichText } from "@/components/RichText";

type ChatMode = "auto" | "rules" | "ai";

interface ChatLink {
  label: string;
  to: string;
}

interface ChatMessage {
  id: string;
  sender: "user" | "agent";
  text: string;
  engine?: "rules" | "ai";
  model?: string;
  suggestions?: string[];
  links?: ChatLink[];
}

const INITIAL_SUGGESTIONS = [
  "Cek revisi & logbook saya",
  "Skill & devices untuk topik saya",
  "Syarat & kesiapan seminar",
  "Forecasting kemampuan & lulus",
  "Rekomendasi topik tersedia",
];

function renderFormattedLine(line: string) {
  const parts = line.split(/(\*\*[^*]+\*\*|_[^_]+_)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("_") && part.endsWith("_")) {
      return (
        <em key={idx} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function CyraPage() {
  const nav = useNavigate();
  const [mode, setMode] = useState<ChatMode>("auto");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      sender: "agent",
      engine: "rules",
      text: "Halo! Saya **CYRA** (*Cyber Research Assistant*), asisten riset & akademik SITA.\nDalam mode **Hybrid (Auto)**, saya menjawab cepat memakai **Rule-Based** untuk data SITA Anda dan otomatis beralih ke **AI** jika Anda bertanya lebih mendalam atau memilih tombol **Lanjut dengan AI**.",
      suggestions: INITIAL_SUGGESTIONS,
    },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const chatMutation = useMutation({
    mutationFn: async (v: { messageText: string; overrideMode?: ChatMode; history: Array<{ sender: "user" | "agent"; text: string }> }) => {
      const res = await apiFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: v.messageText,
          mode: v.overrideMode ?? mode,
          history: v.history,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Gagal memproses pesan");
      return data as {
        agentName: string;
        intent: string;
        engine: "rules" | "ai";
        model?: string;
        reply: string;
        suggestions: string[];
        links: ChatLink[];
      };
    },
    onSuccess: (data) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `agent-${Date.now()}`,
          sender: "agent",
          engine: data.engine,
          model: data.model,
          text: data.reply,
          suggestions: data.suggestions,
          links: data.links,
        },
      ]);
    },
    onError: (err: Error) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: "agent",
          text: `Maaf, terjadi kendala: ${err.message}`,
          suggestions: INITIAL_SUGGESTIONS,
        },
      ]);
    },
  });

  const sendMessage = (text: string, overrideMode?: ChatMode) => {
    const clean = text.trim();
    if (!clean || chatMutation.isPending) return;
    const history = messages
      .filter((m) => m.id !== "welcome")
      .slice(-8)
      .map((m) => ({ sender: m.sender, text: m.text }));
    setMessages((prev) => [
      ...prev,
      {
        id: `user-${Date.now()}`,
        sender: "user",
        text: clean,
      },
    ]);
    setInput("");
    chatMutation.mutate({ messageText: clean, overrideMode, history });
  };

  return (
    <div className="flex flex-col gap-3 w-full h-[calc(100vh-7rem)]">
      {/* Header Halaman */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="text-lg sm:text-2xl font-bold tracking-tight">Tanya CYRA</h1>
            <p className="text-xs sm:text-sm text-muted-foreground">
              Cyber Research Assistant • Asisten Riset & Akademik SITA
            </p>
          </div>
        </div>
      </div>

      {/* Area Chat Utama */}
      <Card className="flex-1 flex flex-col overflow-hidden shadow-xs min-h-0">
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-slate-50">
          {messages.map((msg) => (
            <div key={msg.id} className={`flex flex-col ${msg.sender === "user" ? "items-end" : "items-start"}`}>
              <div
                className={`max-w-[92%] sm:max-w-[78%] lg:max-w-[70%] rounded-xl px-4 py-3 text-xs sm:text-sm leading-relaxed ${msg.sender === "user"
                    ? "bg-primary text-white rounded-br-xs"
                    : "bg-white text-foreground border border-border rounded-bl-xs shadow-2xs"
                  }`}
              >
                <RichText text={msg.text} invert={msg.sender === "user"} />

                {msg.sender === "agent" && msg.engine === "rules" && msg.id !== "welcome" && (
                  <div className="mt-2.5 pt-2 border-t border-border flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={chatMutation.isPending}
                      onClick={() =>
                        sendMessage(
                          "Jelaskan lebih detail dan berikan langkah praktis lanjutan dari penjelasan sebelumnya.",
                          "ai"
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-primary text-white px-2.5 py-1 text-xs font-medium hover:bg-red-800 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles size={11} /> Tanya Lebih Lanjut
                    </button>
                  </div>
                )}

                {msg.links && msg.links.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-3 pt-2.5 border-t border-border">
                    {msg.links.map((lk) => (
                      <button
                        key={lk.to + lk.label}
                        type="button"
                        onClick={() => nav({ to: lk.to as any })}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-700 text-white px-2.5 py-1 text-xs font-medium hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        {lk.label} <ArrowRight size={12} />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {msg.sender === "agent" && msg.suggestions && msg.suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2 max-w-[95%]">
                  {msg.suggestions.map((sug) => (
                    <button
                      key={sug}
                      type="button"
                      disabled={chatMutation.isPending}
                      onClick={() => sendMessage(sug)}
                      className="rounded-full border border-border bg-white px-3 py-1 text-xs font-medium text-foreground hover:border-primary hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {sug}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}

          {chatMutation.isPending && (
            <div className="flex items-start">
              <div className="inline-flex items-center gap-2 rounded-xl border border-border bg-white px-3.5 py-2.5 text-xs sm:text-sm text-muted-foreground">
                <Loader2 size={14} className="animate-spin text-primary" /> CYRA sedang menganalisa data Anda…
              </div>
            </div>
          )}
        </div>

        {/* Input Box */}
        <form
          className="flex items-center gap-2.5 border-t border-border bg-white p-3 sm:p-4 shrink-0"
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(input);
          }}
        >
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Tanyakan topik, skill & devices, revisi logbook, syarat seminar, atau forecasting…"
            className="h-10 text-xs sm:text-sm"
            disabled={chatMutation.isPending}
          />
          <Button
            type="submit"
            className="h-10 px-4 shrink-0"
            disabled={chatMutation.isPending || !input.trim()}
          >
            <Send size={15} className="mr-1.5" /> Kirim
          </Button>
        </form>
      </Card>
    </div>
  );
}
