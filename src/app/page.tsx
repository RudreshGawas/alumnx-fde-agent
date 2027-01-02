"use client";

import React, { useEffect, useState } from "react";
import { MessageSquare, BarChart3 } from "lucide-react";
import { WhatsAppShell } from "@/components/WhatsAppShell";
import { AnalyticsDashboard } from "@/components/AnalyticsDashboard";

interface HealthInfo {
  model: string;
  storage_mode: "supabase" | "local_fallback";
  gemini_configured: boolean;
  mcp_configured: boolean;
  kb_chunks_loaded: number;
  kb_chunks_vectorized: number;
}

const USER_ID_STORAGE_KEY = "alumnx_fde_user_id";

function getOrCreateBrowserUserId(): string {
  try {
    const existing = window.localStorage.getItem(USER_ID_STORAGE_KEY);
    if (existing && existing.length >= 32) return existing;
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    window.localStorage.setItem(USER_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return "";
  }
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<"chat" | "analytics">("chat");
  const [userId, setUserId] = useState<string>("");
  const [hydrated, setHydrated] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [health, setHealth] = useState<HealthInfo | null>(null);

  useEffect(() => {
    const id = getOrCreateBrowserUserId();
    setUserId(id);
    setHydrated(true);

    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => setHealth(d))
      .catch(() => {});
  }, []);

  const handleUserIdReady = (id: string) => {
    if (!id || id === userId) return;
    setUserId(id);
    try {
      window.localStorage.setItem(USER_ID_STORAGE_KEY, id);
    } catch {
      // ignore
    }
  };

  return (
    <div className="h-[100dvh] w-full overflow-hidden flex flex-col md:flex-row bg-[#f0f2f5]">
      {/* Authentic WhatsApp Web Slim Left Navigation Rail (Desktop) */}
      <nav
        aria-label="Primary Navigation"
        className="hidden md:flex w-[64px] shrink-0 flex-col items-center justify-between bg-[#f0f2f5] border-r border-[#d1d7db] py-3 z-20"
      >
        <div className="flex flex-col items-center gap-2">
          {/* Brand Emblem */}
          <div
            title="Alumnx AI Labs"
            className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-white p-0.5 shadow-xs ring-1 ring-black/10 select-none overflow-hidden"
          >
            <img
              src="/alumnx-logo.png"
              alt="Alumnx AI Labs"
              className="h-full w-full object-contain"
            />
          </div>

          {/* Chats Icon */}
          <button
            type="button"
            onClick={() => setActiveTab("chat")}
            title="WhatsApp Chat"
            className="flex flex-col items-center gap-0.5 group"
          >
            <span
              className={`flex h-10 w-10 items-center justify-center rounded-full transition ${
                activeTab === "chat"
                  ? "bg-[#d9fdd3] text-[#008069]"
                  : "text-[#54656f] group-hover:bg-[#e9edef]"
              }`}
            >
              <MessageSquare className="h-5 w-5" />
            </span>
            <span
              className={`text-[10px] font-medium ${
                activeTab === "chat" ? "text-[#008069]" : "text-[#667781]"
              }`}
            >
              Chats
            </span>
          </button>

          {/* Analytics Dashboard Icon */}
          <button
            type="button"
            onClick={() => {
              setActiveTab("analytics");
              setRefreshSignal((s) => s + 1);
            }}
            title="Agent Analytics Dashboard"
            className="flex flex-col items-center gap-0.5 group mt-1"
          >
            <span
              className={`flex h-10 w-10 items-center justify-center rounded-full transition ${
                activeTab === "analytics"
                  ? "bg-indigo-100 text-indigo-700"
                  : "text-[#54656f] group-hover:bg-[#e9edef]"
              }`}
            >
              <BarChart3 className="h-5 w-5" />
            </span>
            <span
              className={`text-[10px] font-medium ${
                activeTab === "analytics" ? "text-indigo-700" : "text-[#667781]"
              }`}
            >
              Analytics
            </span>
          </button>
        </div>

        {/* Subtle Bottom Live Status Dot */}
        <div
          title={
            health?.storage_mode === "supabase"
              ? `Online · Supabase PG · ${health.model}`
              : "Online"
          }
          className="flex flex-col items-center gap-1 pb-1"
        >
          <span className="h-2.5 w-2.5 rounded-full bg-[#00a884] ring-4 ring-[#00a884]/20" />
        </div>
      </nav>

      {/* Compact Mobile Top Switcher */}
      <div className="flex md:hidden items-center justify-between bg-[#075e54] px-3 py-2 text-white border-b border-white/10">
        <span className="text-sm font-bold">Alumnx AI Labs</span>
        <div className="inline-flex rounded-lg bg-black/20 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("chat")}
            className={`rounded-md px-2.5 py-1 font-medium ${
              activeTab === "chat" ? "bg-white text-[#075e54]" : "text-white/80"
            }`}
          >
            Chats
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("analytics");
              setRefreshSignal((s) => s + 1);
            }}
            className={`rounded-md px-2.5 py-1 font-medium ${
              activeTab === "analytics"
                ? "bg-white text-indigo-800"
                : "text-white/80"
            }`}
          >
            Analytics
          </button>
        </div>
      </div>

      {/* Main Workspace Viewport — keep WhatsAppShell mounted so tab switching is 0ms & never wipes state */}
      <main className="flex-1 min-w-0 h-full overflow-hidden relative">
        <div
          className={
            activeTab === "chat" ? "h-full w-full" : "hidden"
          }
        >
          {hydrated && (
            <WhatsAppShell
              userId={userId}
              onUserIdReady={handleUserIdReady}
              onMetricsChanged={() => setRefreshSignal((s) => s + 1)}
            />
          )}
        </div>

        {activeTab === "analytics" && (
          <div className="h-full w-full overflow-hidden">
            <AnalyticsDashboard refreshSignal={refreshSignal} health={health} />
          </div>
        )}
      </main>
    </div>
  );
}
