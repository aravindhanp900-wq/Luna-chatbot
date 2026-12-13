import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle,
  Check,
  Copy,
  Eraser,
  FileArchive,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileVideo,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  Plus,
  Presentation,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  UploadCloud,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn, formatBytes } from "@/lib/utils";
import type {
  AssistantState,
  ChatMessage,
  FileCategory,
  LanguageCode,
  PendingAttachmentItem,
} from "@/types/index";

function AttachmentCategoryIcon({
  category,
  className = "h-4 w-4",
}: {
  category: FileCategory;
  className?: string;
}) {
  switch (category) {
    case "image":
      return <ImageIcon className={className} />;
    case "spreadsheet":
      return <FileSpreadsheet className={className} />;
    case "presentation":
      return <Presentation className={className} />;
    case "code":
      return <FileCode2 className={className} />;
    case "archive":
      return <FileArchive className={className} />;
    case "audio":
      return <FileAudio className={className} />;
    case "video":
      return <FileVideo className={className} />;
    default:
      return <FileText className={className} />;
  }
}

const ACCEPT_BY_FILTER = {
  images: "image/*,.png,.jpg,.jpeg,.webp,.gif",
  docs: ".pdf,.doc,.docx,.txt,.md,.rtf,.xls,.xlsx,.csv,.ods,.ppt,.pptx,.odp",
  mediaAndCode:
    ".py,.js,.jsx,.ts,.tsx,.html,.css,.json,.xml,.sql,.java,.c,.cpp,.zip,.mp3,.wav,.m4a,.ogg,.mp4,.mov,.webm",
  all: ".pdf,.doc,.docx,.txt,.md,.rtf,.xls,.xlsx,.csv,.ods,.ppt,.pptx,.odp,.png,.jpg,.jpeg,.webp,.gif,.py,.js,.jsx,.ts,.tsx,.html,.css,.json,.xml,.sql,.java,.c,.cpp,.zip,.mp3,.wav,.m4a,.ogg,.mp4,.mov,.webm",
} as const;

interface ChatPanelProps {
  conversationTitle: string;
  userName?: string;
  messages: ChatMessage[];
  streamingText: string;
  isGenerating: boolean;
  assistantState: AssistantState;
  language: LanguageCode;
  pendingAttachments: PendingAttachmentItem[];
  isListening: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  voiceConversationMode: boolean;
  wakeWordEnabled?: boolean;
  listenMode?: "direct" | "wake";
  interimTranscript: string;
  sttSupported: boolean;
  onUploadFiles: (files: File[]) => Promise<void>;
  onRetryAttachment: (localId: string) => void;
  onRemovePendingAttachment: (localId: string) => void;
  onSendMessage: (text: string) => Promise<void>;
  onStopGenerating: () => void;
  onRegenerate: () => Promise<void>;
  onEditAndResend?: (messageId: string, newText: string) => Promise<void>;
  onClearConversation: () => Promise<void>;
  onToggleListening: () => void;
  onToggleMute: () => void;
  onToggleVoiceConversationMode: () => void;
  onSpeakMessage: (text: string, lang: LanguageCode) => void;
  onStopSpeaking: () => void;
}

const QUICK_PROMPTS: Record<LanguageCode, string[]> = {
  en: [
    "Run a systems briefing on quantum computing trends.",
    "Write a clean FastAPI + WebSocket microservice template.",
    "Analyze my uploaded document and summarize key risks.",
  ],
  ta: [
    "செயற்கை நுண்ணறிவு (AI) எதிர்காலம் பற்றி சுருக்கமாக கூறு.",
    "Python-இல் ஒரு வேகமான API உருவாக்க உதவு.",
    "நான் பதிவேற்றிய கோப்பை ஆய்வு செய்து முக்கிய குறிப்புகளை வழங்கு.",
  ],
};

const INITIAL_VISIBLE_MESSAGES = 40;

interface ChatMessageItemProps {
  msg: ChatMessage;
  isLatestAssistant: boolean;
  isGenerating: boolean;
  isSpeaking: boolean;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  onSpeakMessage: (text: string, lang: LanguageCode) => void;
  onStopSpeaking: () => void;
  onRegenerate: () => Promise<void>;
  onEditAndResend?: (messageId: string, newText: string) => Promise<void>;
}

const ChatMessageItem = React.memo<ChatMessageItemProps>(
  ({
    msg,
    isLatestAssistant,
    isGenerating,
    isSpeaking,
    copiedId,
    onCopy,
    onSpeakMessage,
    onStopSpeaking,
    onRegenerate,
    onEditAndResend,
  }) => {
    const isUser = msg.role === "user";
    const [isEditing, setIsEditing] = useState(false);
    const [editDraft, setEditDraft] = useState(msg.content);

    const handleCommitEdit = async () => {
      const trimmed = editDraft.trim();
      if (!trimmed || !onEditAndResend || isGenerating) return;
      setIsEditing(false);
      await onEditAndResend(msg.id, trimmed);
    };

    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
        className={cn(
          "group flex flex-col gap-1.5",
          isUser ? "items-end" : "items-start"
        )}
      >
        <div className="flex items-center gap-2 px-1">
          {!isUser && (
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-sky-400/50 dark:border-cyan-400/40 bg-sky-500/10 dark:bg-cyan-500/15 text-sky-600 dark:text-cyan-300">
              <Sparkles className="h-3 w-3" />
            </span>
          )}
          <span className="font-mono text-[10px] uppercase tracking-widest text-slate-500 dark:text-slate-400">
            {isUser ? "You" : "LUNA"}
          </span>
        </div>

        <div
          className={cn(
            "rounded-2xl px-4 py-3 text-[15px] transition-colors",
            isEditing ? "w-full max-w-[92%] sm:max-w-[85%]" : "max-w-[92%] sm:max-w-[85%]",
            isUser
              ? "border border-sky-500/70 dark:border-cyan-400/40 bg-gradient-to-br from-sky-600 to-cyan-600 dark:from-cyan-500/20 dark:to-sky-600/20 text-white dark:text-slate-50 shadow-sm dark:shadow-[0_0_18px_rgba(0,240,255,0.08)]"
              : "w-full border border-slate-200/90 dark:border-sky-500/25 bg-white/95 dark:bg-slate-950/80 text-slate-900 dark:text-slate-100 shadow-sm dark:shadow-none"
          )}
        >
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {msg.attachments.map((att) => (
                <span
                  key={att.file_id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 dark:border-cyan-400/30 bg-white/15 dark:bg-cyan-950/50 px-2.5 py-1 text-[11px] text-white dark:text-cyan-200"
                >
                  <AttachmentCategoryIcon
                    category={att.file_category}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  {att.filename}
                </span>
              ))}
            </div>
          )}

          {isUser ? (
            isEditing ? (
              <div className="space-y-2.5">
                <textarea
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  rows={3}
                  autoFocus
                  aria-label="Edit message"
                  className="w-full resize-y rounded-xl border border-white/30 dark:border-cyan-400/40 bg-slate-900/80 p-2.5 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/60"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsEditing(false);
                      setEditDraft(msg.content);
                    }}
                    className="rounded-lg border border-white/30 dark:border-slate-600 px-3 py-1 text-xs font-medium text-white dark:text-slate-300 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCommitEdit()}
                    disabled={!editDraft.trim() || isGenerating}
                    className="rounded-lg bg-white text-sky-700 dark:bg-cyan-500 dark:text-slate-950 px-3 py-1 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    Save & Resend
                  </button>
                </div>
              </div>
            ) : (
              <p className="whitespace-pre-wrap leading-7">{msg.content}</p>
            )
          ) : (
            <MarkdownMessage content={msg.content} />
          )}
        </div>

        {isUser && !isEditing && onEditAndResend && !isGenerating && !msg.id.startsWith("temp-") && (
          <div className="flex items-center gap-1 px-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() => {
                setEditDraft(msg.content);
                setIsEditing(true);
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-slate-500 dark:text-slate-400 transition-colors hover:bg-slate-200/70 dark:hover:bg-cyan-500/10 hover:text-sky-700 dark:hover:text-cyan-200"
              title="Edit message and resend"
            >
              <Pencil className="h-3 w-3" />
              Edit
            </button>
          </div>
        )}

        {!isUser && (
          <div className="flex items-center gap-1 px-1">
            <button
              type="button"
              onClick={() => onCopy(msg.id, msg.content)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-500 dark:text-slate-400 transition-colors hover:bg-slate-200/70 dark:hover:bg-cyan-500/10 hover:text-sky-700 dark:hover:text-cyan-200"
            >
              {copiedId === msg.id ? (
                <>
                  <Check className="h-3 w-3 text-emerald-500 dark:text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() =>
                isSpeaking
                  ? onStopSpeaking()
                  : onSpeakMessage(msg.content, msg.language)
              }
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-500 dark:text-slate-400 transition-colors hover:bg-slate-200/70 dark:hover:bg-cyan-500/10 hover:text-sky-700 dark:hover:text-cyan-200"
            >
              <Volume2 className="h-3 w-3" />
              {isSpeaking ? "Stop Voice" : "Speak"}
            </button>

            {isLatestAssistant && !isGenerating && (
              <button
                type="button"
                onClick={() => void onRegenerate()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-500 dark:text-slate-400 transition-colors hover:bg-slate-200/70 dark:hover:bg-cyan-500/10 hover:text-sky-700 dark:hover:text-cyan-200"
              >
                <RefreshCw className="h-3 w-3" />
                Regenerate
              </button>
            )}
          </div>
        )}
      </motion.div>
    );
  }
);

export const ChatPanel: React.FC<ChatPanelProps> = React.memo(({
  conversationTitle,
  userName,
  messages,
  streamingText,
  isGenerating,
  language,
  pendingAttachments,
  isListening,
  isSpeaking,
  isMuted,
  voiceConversationMode,
  wakeWordEnabled = false,
  listenMode = "direct",
  interimTranscript,
  sttSupported,
  onUploadFiles,
  onRetryAttachment,
  onRemovePendingAttachment,
  onSendMessage,
  onStopGenerating,
  onRegenerate,
  onEditAndResend,
  onClearConversation,
  onToggleListening,
  onToggleMute,
  onToggleVoiceConversationMode,
  onSpeakMessage,
  onStopSpeaking,
}) => {
  const [input, setInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_MESSAGES);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pickerAccept, setPickerAccept] = useState<string>(ACCEPT_BY_FILTER.all);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const dragCounterRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement>(null);

  const hasUploadingAttachment = useMemo(
    () => pendingAttachments.some((p) => p.status === "uploading"),
    [pendingAttachments]
  );
  const hasReadyAttachment = useMemo(
    () => pendingAttachments.some((p) => p.status === "uploaded"),
    [pendingAttachments]
  );

  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE_MESSAGES);
  }, [conversationTitle]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: streamingText ? "auto" : "smooth" });
  }, [messages.length, streamingText]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const handleOutsideClick = (evt: MouseEvent) => {
      if (
        attachMenuRef.current &&
        !attachMenuRef.current.contains(evt.target as Node)
      ) {
        setAttachMenuOpen(false);
      }
    };
    const handleEsc = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") setAttachMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [attachMenuOpen]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (isGenerating || hasUploadingAttachment) return;
    if (!trimmed && !hasReadyAttachment) return;
    setInput("");
    await onSendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const openFilePicker = (accept: string) => {
    setAttachMenuOpen(false);
    setPickerAccept(accept);
    window.setTimeout(() => {
      fileInputRef.current?.click();
    }, 0);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (selected.length === 0) return;
    await onUploadFiles(selected);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer?.types?.includes("Files")) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDraggingFiles(false);
    const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (dropped.length > 0) {
      await onUploadFiles(dropped);
    }
  };

  const handleCopyMessage = useCallback(async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }, []);

  const visibleMessages = useMemo(() => {
    if (messages.length <= visibleLimit) return messages;
    return messages.slice(messages.length - visibleLimit);
  }, [messages, visibleLimit]);

  const hiddenCount = Math.max(0, messages.length - visibleMessages.length);
  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i].id;
    }
    return null;
  }, [messages]);

  return (
    <section
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      className="relative flex h-full min-h-0 flex-col rounded-2xl hud-glass overflow-hidden"
    >
      {/* Drag-and-Drop Overlay */}
      {isDraggingFiles && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-cyan-400 bg-slate-950/85 backdrop-blur-md">
          <div className="flex flex-col items-center gap-3 text-center px-6">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-cyan-400/50 bg-cyan-500/15 text-cyan-300 shadow-neon-cyan">
              <UploadCloud className="h-7 w-7" />
            </div>
            <div>
              <p className="font-display text-base font-bold tracking-wider text-cyan-100">
                Drop files to attach to LUNA
              </p>
              <p className="mt-1 text-xs text-slate-300">
                Supports PDF, Word, Excel, PowerPoint, Images, Code, ZIP, Audio &amp; Video (up to 25 MB each)
              </p>
            </div>
          </div>
        </div>
      )}
      {/* Chat Header */}
      <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-cyan-500/20 px-4 py-3 bg-white/75 dark:bg-slate-950/40">
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-widest text-sky-600 dark:text-cyan-400/80">
            {language === "ta" ? "செயல்பாட்டில் உள்ள உரையாடல்" : "Active Transmission"}
          </p>
          <h2 className="truncate font-hud text-base font-semibold tracking-wide text-slate-900 dark:text-slate-100">
            {conversationTitle}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="hud"
            size="sm"
            onClick={onToggleVoiceConversationMode}
            className={cn(
              "text-xs",
              voiceConversationMode &&
                "border-cyan-300 bg-cyan-500/25 text-cyan-100 shadow-neon-cyan"
            )}
            title="Hands-free continuous voice conversation mode"
          >
            <Radio
              className={cn(
                "h-3.5 w-3.5",
                voiceConversationMode && "animate-pulse text-cyan-300"
              )}
            />
            <span className="hidden sm:inline">
              {voiceConversationMode
                ? language === "ta"
                  ? "குரல் சுழற்சி: ON"
                  : "Voice Loop: ON"
                : language === "ta"
                ? "குரல் சுழற்சி"
                : "Voice Loop"}
            </span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onToggleMute}
            title={isMuted ? "Unmute LUNA voice" : "Mute LUNA voice"}
          >
            {isMuted ? (
              <VolumeX className="h-4 w-4 text-amber-400" />
            ) : (
              <Volume2 className="h-4 w-4 text-cyan-300" />
            )}
          </Button>

          {messages.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void onClearConversation()}
              title="Clear conversation messages"
            >
              <Eraser className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {language === "ta" ? "அழி" : "Clear"}
              </span>
            </Button>
          )}
        </div>
      </div>

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        {messages.length === 0 && !streamingText ? (
          <div className="flex h-full flex-col items-center justify-center py-8 text-center">
            <div className="max-w-lg space-y-5">
              <div>
                <Badge variant="cyan" className="mb-3">
                  {language === "ta" ? "தமிழ் + English Ready" : "Neural Link Online"}
                </Badge>
                <h3 className="font-display text-2xl font-bold tracking-wider text-slate-900 dark:text-cyan-100 hud-text-glow">
                  {language === "ta"
                    ? userName
                      ? `மீண்டும் வருக, ${userName}!`
                      : "வணக்கம். நான் லூனா."
                    : userName
                    ? `Welcome back, ${userName}!`
                    : "At your service."}
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                  {language === "ta"
                    ? "குரல் அல்லது உரை மூலம் உரையாடுங்கள். PDF, TXT, DOCX மற்றும் படங்களைப் பதிவேற்றலாம்."
                    : "Speak naturally, upload documents or images for analysis, or enter a command below."}
                </p>
              </div>

              <div className="grid gap-2.5 text-left">
                {QUICK_PROMPTS[language].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void onSendMessage(prompt)}
                    className="rounded-xl border border-slate-200 dark:border-sky-500/20 bg-white/80 dark:bg-slate-950/60 px-3.5 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 transition-all hover:border-sky-400 dark:hover:border-cyan-400/50 hover:bg-sky-50 dark:hover:bg-cyan-500/10 hover:text-sky-900 dark:hover:text-cyan-100 shadow-sm dark:shadow-none"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-3xl space-y-5">
            {hiddenCount > 0 && (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + 40)}
                  className="rounded-full border border-slate-300 dark:border-cyan-500/30 bg-white/90 dark:bg-slate-950/80 px-3 py-1 font-mono text-[11px] text-sky-700 dark:text-cyan-300 hover:bg-sky-50 dark:hover:bg-cyan-500/15"
                >
                  Load {Math.min(40, hiddenCount)} earlier messages ({hiddenCount} hidden)
                </button>
              </div>
            )}
            {visibleMessages.map((msg) => (
              <ChatMessageItem
                key={msg.id}
                msg={msg}
                isLatestAssistant={msg.id === lastAssistantId}
                isGenerating={isGenerating}
                isSpeaking={isSpeaking}
                copiedId={copiedId}
                onCopy={handleCopyMessage}
                onSpeakMessage={onSpeakMessage}
                onStopSpeaking={onStopSpeaking}
                onRegenerate={onRegenerate}
                onEditAndResend={onEditAndResend}
              />
            ))}

            {(isGenerating || streamingText) && (
              <div className="flex flex-col items-start gap-1.5">
                <div className="flex items-center gap-2 px-1">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-sky-400/50 dark:border-cyan-400/40 bg-sky-500/10 dark:bg-cyan-500/15 text-sky-600 dark:text-cyan-300">
                    <Sparkles className="h-3 w-3 animate-pulse" />
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-widest text-sky-600 dark:text-cyan-400">
                    LUNA · Streaming
                  </span>
                </div>
                <div className="w-full max-w-[92%] sm:max-w-[85%] rounded-2xl border border-sky-300 dark:border-cyan-400/35 bg-white/95 dark:bg-slate-950/85 px-4 py-3 text-[15px] shadow-sm dark:shadow-neon-cyan">
                  {streamingText ? (
                    <MarkdownMessage content={streamingText} />
                  ) : (
                    <div className="flex items-center gap-2 text-xs font-mono text-sky-600 dark:text-cyan-300">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Synthesizing neural response...
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Live Speech Transcript Banner */}
      {(isListening || interimTranscript) && (
        <div className="border-t border-sky-200 dark:border-cyan-400/30 bg-sky-50/90 dark:bg-cyan-950/40 px-4 py-2 text-xs text-sky-900 dark:text-cyan-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2 w-2 rounded-full bg-cyan-400 animate-ping shrink-0" />
            <span className="truncate font-mono">
              {interimTranscript ||
                (listenMode === "wake" && wakeWordEnabled
                  ? language === "ta"
                    ? '"லூனா" என்று கூறி கட்டளையிடுங்கள்...'
                    : 'Listening for "Hey LUNA" wake command...'
                  : language === "ta"
                  ? "கேட்டுக்கொண்டிருக்கிறேன்... பேசுங்கள்"
                  : "Listening for voice command or message...")}
            </span>
          </div>
          <Button
            type="button"
            variant="hud"
            size="sm"
            onClick={onToggleListening}
          >
            {language === "ta" ? "நிறுத்து" : "Stop"}
          </Button>
        </div>
      )}

      {/* Pending Attachment Preview Cards */}
      {pendingAttachments.length > 0 && (
        <div className="border-t border-slate-200/80 dark:border-cyan-500/20 bg-slate-50/90 dark:bg-slate-950/75 px-3 py-2.5">
          <div className="mx-auto flex max-w-3xl flex-wrap gap-2">
            {pendingAttachments.map((att) => (
              <div
                key={att.localId}
                className={cn(
                  "relative flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-xs transition-all max-w-[260px]",
                  att.status === "error"
                    ? "border-red-400/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-200"
                    : att.status === "uploading"
                    ? "border-sky-400/50 dark:border-cyan-400/50 bg-white dark:bg-slate-900/90 text-slate-800 dark:text-cyan-100"
                    : "border-slate-200 dark:border-cyan-400/35 bg-white dark:bg-cyan-500/10 text-slate-800 dark:text-cyan-100"
                )}
              >
                {att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.filename}
                    className="h-10 w-10 shrink-0 rounded-lg border border-slate-200 dark:border-cyan-400/30 object-cover"
                  />
                ) : (
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-cyan-500/30 bg-sky-50 dark:bg-cyan-950/50 text-sky-600 dark:text-cyan-300">
                    <AttachmentCategoryIcon category={att.fileCategory} className="h-4 w-4" />
                  </div>
                )}

                <div className="min-w-0 flex-1 space-y-1">
                  <p className="truncate font-medium leading-tight">{att.filename}</p>
                  <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    <span className="uppercase">{att.extension || att.fileCategory}</span>
                    <span>·</span>
                    <span>{formatBytes(att.sizeBytes)}</span>
                    {att.status === "uploaded" && (
                      <Check className="h-3 w-3 text-emerald-500 dark:text-emerald-400" />
                    )}
                    {att.status === "uploading" && (
                      <span className="text-sky-600 dark:text-cyan-300">{att.progress}%</span>
                    )}
                    {att.status === "error" && (
                      <AlertCircle className="h-3 w-3 text-red-500 dark:text-red-400" />
                    )}
                  </div>

                  {att.status === "uploading" && (
                    <div className="h-1 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className="h-full rounded-full bg-sky-500 dark:bg-cyan-400 transition-all duration-150"
                        style={{ width: `${Math.max(8, att.progress)}%` }}
                      />
                    </div>
                  )}

                  {att.status === "error" && att.error && (
                    <p className="truncate text-[10px] text-red-600 dark:text-red-300" title={att.error}>
                      {att.error}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-0.5 self-start">
                  {att.status === "error" && (
                    <button
                      type="button"
                      onClick={() => onRetryAttachment(att.localId)}
                      title="Retry upload"
                      aria-label={`Retry upload ${att.filename}`}
                      className="rounded p-1 text-amber-500 hover:bg-amber-500/15"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemovePendingAttachment(att.localId)}
                    title={att.status === "uploading" ? "Cancel upload" : "Remove attachment"}
                    aria-label={`Remove ${att.filename}`}
                    className="rounded p-1 text-slate-400 hover:bg-red-500/15 hover:text-red-500 dark:hover:text-red-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Command Input Dock */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="border-t border-slate-200/80 dark:border-cyan-500/20 bg-white/85 dark:bg-slate-950/75 p-3"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={pickerAccept}
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        <div className="relative mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-slate-300 dark:border-sky-500/25 bg-white dark:bg-slate-900/60 p-2 focus-within:border-sky-500 dark:focus-within:border-cyan-400/60 shadow-sm dark:shadow-none focus-within:shadow-neon-cyan transition-all">
          {/* ChatGPT-Style Plus Attachment Menu */}
          <div ref={attachMenuRef} className="relative">
            {attachMenuOpen && (
              <div className="absolute bottom-12 left-0 z-40 w-64 rounded-2xl border border-slate-200 dark:border-cyan-500/30 bg-white dark:bg-slate-950/95 p-1.5 shadow-xl backdrop-blur-xl">
                <p className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Attach Files
                </p>
                <button
                  type="button"
                  onClick={() => openFilePicker(ACCEPT_BY_FILTER.images)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-100 hover:bg-sky-50 dark:hover:bg-cyan-500/15"
                >
                  <ImageIcon className="h-4 w-4 text-sky-600 dark:text-cyan-300" />
                  <div>
                    <p>Photos &amp; Images</p>
                    <p className="text-[10px] text-slate-400">PNG, JPG, WEBP, GIF</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => openFilePicker(ACCEPT_BY_FILTER.docs)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-100 hover:bg-sky-50 dark:hover:bg-cyan-500/15"
                >
                  <FileText className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />
                  <div>
                    <p>Documents &amp; Sheets</p>
                    <p className="text-[10px] text-slate-400">PDF, Word, Excel, PowerPoint</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => openFilePicker(ACCEPT_BY_FILTER.mediaAndCode)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-100 hover:bg-sky-50 dark:hover:bg-cyan-500/15"
                >
                  <FileCode2 className="h-4 w-4 text-indigo-600 dark:text-indigo-300" />
                  <div>
                    <p>Code, ZIP, Audio &amp; Video</p>
                    <p className="text-[10px] text-slate-400">PY, JS, TS, ZIP, MP3, MP4</p>
                  </div>
                </button>
                <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
                <button
                  type="button"
                  onClick={() => openFilePicker(ACCEPT_BY_FILTER.all)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-sky-700 dark:text-cyan-200 hover:bg-sky-50 dark:hover:bg-cyan-500/15"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>Browse all computer files...</span>
                </button>
              </div>
            )}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={isGenerating}
              onClick={() => setAttachMenuOpen((prev) => !prev)}
              aria-label="Attach files or photos"
              title="Add files, photos, documents, code, audio, or video"
              className={cn(
                "rounded-xl transition-transform",
                attachMenuOpen && "bg-sky-100 dark:bg-cyan-500/20 rotate-45"
              )}
            >
              {hasUploadingAttachment ? (
                <Loader2 className="h-4 w-4 animate-spin text-sky-600 dark:text-cyan-300" />
              ) : (
                <Plus className="h-5 w-5 text-slate-700 dark:text-cyan-300" />
              )}
            </Button>
          </div>

          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            placeholder={
              language === "ta"
                ? "லூனாவிடம் தமிழில் அல்லது ஆங்கிலத்தில் கேளுங்கள்..."
                : "Ask LUNA in English, தமிழ், or Tanglish..."
            }
            className="max-h-36 min-h-[38px] flex-1 resize-none bg-transparent py-1.5 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
          />

          <Button
            type="button"
            variant={isListening ? "default" : "hud"}
            size="icon"
            disabled={!sttSupported}
            onClick={onToggleListening}
            title={
              !sttSupported
                ? "Speech recognition unavailable in this browser"
                : isListening
                ? "Stop listening"
                : "Speak to LUNA"
            }
            className={cn(isListening && "animate-pulse")}
          >
            {isListening ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </Button>

          {isGenerating ? (
            <Button
              type="button"
              variant="destructive"
              size="icon"
              onClick={onStopGenerating}
              title="Stop response"
            >
              <Square className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={hasUploadingAttachment || (!input.trim() && !hasReadyAttachment)}
              title={
                hasUploadingAttachment
                  ? "Waiting for file upload to finish"
                  : "Send command"
              }
            >
              <Send className="h-4 w-4" />
            </Button>
          )}
        </div>
      </form>
    </section>
  );
});
