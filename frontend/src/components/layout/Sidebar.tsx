import React, { useState } from "react";
import {
  Check,
  Cpu,
  LogOut,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn, formatRelativeTime } from "@/lib/utils";
import type { ConversationSummary, LanguageCode, UserProfile } from "@/types/index";

interface SidebarProps {
  user: UserProfile;
  uiLanguage?: LanguageCode;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  onOpenProfile: () => void;
  onLogout: () => void;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  user,
  uiLanguage = "en",
  conversations,
  activeConversationId,
  searchQuery,
  onSearchChange,
  onSelectConversation,
  onNewChat,
  onRenameConversation,
  onDeleteConversation,
  onOpenProfile,
  onLogout,
  isOpenMobile,
  onCloseMobile,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const startRename = (conv: ConversationSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(conv.id);
    setEditingTitle(conv.title);
  };

  const commitRename = async (id: string, e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = editingTitle.trim();
    if (trimmed) {
      await onRenameConversation(id, trimmed);
    }
    setEditingId(null);
  };

  return (
    <>
      {isOpenMobile && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/75 backdrop-blur-sm lg:hidden"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-72 flex-col hud-glass border-r border-cyan-500/20 transition-transform duration-300 lg:static lg:translate-x-0",
          isOpenMobile ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {/* Brand Header */}
        <div className="flex items-center justify-between border-b border-cyan-500/20 px-4 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/50 bg-cyan-500/15 shadow-neon-cyan">
              <Cpu className="h-5 w-5 text-cyan-300" />
            </div>
            <div>
              <h1 className="font-display text-sm font-bold tracking-[0.2em] text-cyan-200 hud-text-glow">
                LUNA AI
              </h1>
              <p className="font-mono text-[10px] uppercase tracking-widest text-sky-400/80">
                Neural Command
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-cyan-500/10 hover:text-cyan-200 lg:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* New Chat + Search */}
        <div className="space-y-3 p-3.5 border-b border-cyan-500/15">
          <Button
            onClick={() => {
              onNewChat();
              onCloseMobile();
            }}
            className="w-full justify-center gap-2 font-hud text-sm tracking-wider uppercase"
          >
            <Plus className="h-4 w-4" />
            {uiLanguage === "ta" ? "புதிய உரையாடல்" : "New Mission"}
          </Button>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <Input
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={uiLanguage === "ta" ? "பதிவுகளில் தேடுக..." : "Search memory logs..."}
              className="h-9 pl-8 text-xs bg-slate-950/80"
            />
          </div>
        </div>

        {/* Conversations List */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-1.5">
          <div className="px-2 pb-1 flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-widest text-slate-400">
              {uiLanguage === "ta"
                ? `நினைவகப் பதிவுகள் (${conversations.length})`
                : `Memory Archives (${conversations.length})`}
            </span>
          </div>

          {conversations.length === 0 ? (
            <div className="rounded-xl border border-dashed border-sky-500/20 p-4 text-center text-xs text-slate-400">
              {searchQuery
                ? "No matching conversations found."
                : "No conversations yet. Start a new mission."}
            </div>
          ) : (
            conversations.map((conv) => {
              const isActive = conv.id === activeConversationId;
              const isEditing = editingId === conv.id;

              return (
                <div
                  key={conv.id}
                  onClick={() => {
                    if (!isEditing) {
                      onSelectConversation(conv.id);
                      onCloseMobile();
                    }
                  }}
                  className={cn(
                    "group relative flex cursor-pointer flex-col gap-1 rounded-xl border px-3 py-2.5 transition-all",
                    isActive
                      ? "border-cyan-400/50 bg-cyan-500/12 shadow-[0_0_16px_rgba(0,240,255,0.12)]"
                      : "border-transparent hover:border-sky-500/25 hover:bg-slate-900/60"
                  )}
                >
                  {isEditing ? (
                    <form
                      onSubmit={(e) => void commitRename(conv.id, e)}
                      className="flex items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Input
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        autoFocus
                        className="h-7 px-2 text-xs"
                      />
                      <button
                        type="submit"
                        className="rounded p-1 text-emerald-400 hover:bg-emerald-500/15"
                        aria-label="Save title"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800"
                        aria-label="Cancel rename"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <MessageSquare
                            className={cn(
                              "h-3.5 w-3.5 shrink-0",
                              isActive ? "text-cyan-300" : "text-sky-400/70"
                            )}
                          />
                          <span className="truncate text-xs font-medium text-slate-800 dark:text-slate-100">
                            {conv.title}
                          </span>
                        </div>
                        <div
                          className={cn(
                            "flex shrink-0 items-center gap-0.5 transition-opacity",
                            confirmDeleteId === conv.id
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100"
                          )}
                        >
                          {confirmDeleteId === conv.id ? (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(null);
                                  void onDeleteConversation(conv.id);
                                }}
                                className="rounded p-1 text-red-400 hover:bg-red-500/20 hover:text-red-300"
                                title="Confirm delete"
                                aria-label="Confirm delete conversation"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(null);
                                }}
                                className="rounded p-1 text-slate-400 hover:bg-slate-700/60 hover:text-slate-200"
                                title="Cancel delete"
                                aria-label="Cancel delete conversation"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={(e) => startRename(conv, e)}
                                className="rounded p-1 text-slate-400 hover:bg-cyan-500/15 hover:text-cyan-500 dark:hover:text-cyan-200"
                                title="Rename"
                                aria-label="Rename conversation"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(conv.id);
                                }}
                                className="rounded p-1 text-slate-400 hover:bg-red-500/15 hover:text-red-400 dark:hover:text-red-300"
                                title="Delete"
                                aria-label="Delete conversation"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="truncate max-w-[140px]">
                          {conv.last_message_preview || "Empty session"}
                        </span>
                        <span className="font-mono shrink-0">
                          {conv.language === "ta" ? "தமிழ்" : "EN"} ·{" "}
                          {formatRelativeTime(conv.updated_at)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* User Profile Footer */}
        <div className="border-t border-cyan-500/20 p-3">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-sky-500/20 bg-slate-950/60 px-3 py-2">
            <button
              type="button"
              onClick={onOpenProfile}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left hover:opacity-90"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
                {user.avatar_url ? (
                  <img
                    src={user.avatar_url}
                    alt={user.full_name}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <User className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-100">
                  {user.full_name}
                </p>
                <p className="truncate font-mono text-[10px] text-slate-400">
                  {user.email}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-red-500/15 hover:text-red-300"
              title="Sign Out to switch account"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{uiLanguage === "ta" ? "வெளியேறு" : "Sign Out"}</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
});
