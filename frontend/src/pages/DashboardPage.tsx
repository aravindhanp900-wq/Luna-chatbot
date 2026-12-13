import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Headphones,
  HelpCircle,
  LogOut,
  Menu,
  Mic,
  Monitor,
  Moon,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  Volume2,
} from "lucide-react";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { Sidebar } from "@/components/layout/Sidebar";
import { ProfileModal } from "@/components/profile/ProfileModal";
import { AudioWaveform } from "@/components/voice/AudioWaveform";

const LazyJarvisOrb = React.lazy(() =>
  import("@/components/three/JarvisOrb").then((m) => ({ default: m.JarvisOrb }))
);
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/hooks/useTheme";
import {
  useVoiceAssistant,
  type VoiceListenMode,
} from "@/hooks/useVoiceAssistant";
import {
  parseVoiceCommand,
  VOICE_COMMAND_EXAMPLES,
  type ParsedVoiceIntent,
} from "@/lib/voiceCommands";
import {
  chatApi,
  extractApiErrorMessage,
  filesApi,
  streamChatCompletion,
  systemApi,
  voiceApi,
} from "@/services/api";
import { cn } from "@/lib/utils";
import type {
  AssistantState,
  ChatMessage,
  ConversationSummary,
  FileCategory,
  HealthStatus,
  LanguageCode,
  PendingAttachmentItem,
  SystemActionName,
  SystemCapabilities,
  UploadedFile,
  VoiceConfig,
} from "@/types/index";

const MAX_CLIENT_UPLOAD_BYTES = 25 * 1024 * 1024;

const CLIENT_EXT_CATEGORY: Record<string, FileCategory> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  pdf: "pdf",
  doc: "document",
  docx: "document",
  rtf: "document",
  txt: "text",
  md: "text",
  xls: "spreadsheet",
  xlsx: "spreadsheet",
  csv: "spreadsheet",
  ods: "spreadsheet",
  ppt: "presentation",
  pptx: "presentation",
  odp: "presentation",
  py: "code",
  js: "code",
  jsx: "code",
  ts: "code",
  tsx: "code",
  html: "code",
  css: "code",
  json: "code",
  xml: "code",
  sql: "code",
  java: "code",
  c: "code",
  cpp: "code",
  zip: "archive",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  ogg: "audio",
  mp4: "video",
  mov: "video",
  webm: "video",
};

function uploadedFileToPendingItem(f: UploadedFile): PendingAttachmentItem {
  const parts = f.filename.split(".");
  const ext = parts.length > 1 ? parts.pop()!.toLowerCase() : "";
  return {
    localId: `srv-${f.id}`,
    file: new File([], f.filename, { type: f.content_type }),
    filename: f.filename,
    extension: ext,
    sizeBytes: f.size_bytes,
    fileCategory: f.file_category,
    status: "uploaded",
    progress: 100,
    uploadedFile: f,
  };
}

interface PendingSystemRequest {
  systemAction: SystemActionName;
  target?: string;
  label: string;
  requiresConfirmation?: boolean;
  fromVoice: boolean;
  raw: string;
}

const STATE_LABEL: Record<AssistantState, string> = {
  idle: "STANDBY · READY",
  listening: "LISTENING · AUDIO INPUT",
  thinking: "THINKING · NEURAL SYNTHESIS",
  speaking: "SPEAKING · VOICE OUTPUT",
  processing: "PROCESSING · FOCUSED CORE",
};

export const DashboardPage: React.FC = () => {
  const { user, logout, updateProfile } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const language: LanguageCode = (user?.preferred_language || "en") as LanguageCode;
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState<string>("New LUNA Session");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentItem[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [showVoiceCommands, setShowVoiceCommands] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig | null>(null);
  const [systemCapabilities, setSystemCapabilities] =
    useState<SystemCapabilities | null>(null);
  const [systemPermissionGranted, setSystemPermissionGranted] = useState<boolean>(
    () =>
      user?.id
        ? localStorage.getItem(`jarvis_sys_perm_${user.id}`) === "true"
        : false
  );
  const [pendingSystemCommand, setPendingSystemCommand] =
    useState<PendingSystemRequest | null>(null);
  const [isExecutingSystemCmd, setIsExecutingSystemCmd] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const isSendingRef = useRef(false);
  const streamDeltaBufRef = useRef("");
  const streamRafRef = useRef<number | null>(null);
  const onVoiceTranscriptRef = useRef<
    (transcript: string, mode: VoiceListenMode) => void
  >(() => {});
  const runParsedIntentRef = useRef<
    (intent: ParsedVoiceIntent, opts: { fromVoice: boolean }) => boolean
  >(() => false);

  const enqueueStreamDelta = useCallback((delta: string) => {
    streamDeltaBufRef.current += delta;
    if (streamRafRef.current === null) {
      streamRafRef.current = requestAnimationFrame(() => {
        streamRafRef.current = null;
        const batch = streamDeltaBufRef.current;
        if (batch) {
          streamDeltaBufRef.current = "";
          setStreamingText((prev) => prev + batch);
        }
      });
    }
  }, []);

  const resetStreamBuffer = useCallback(() => {
    if (streamRafRef.current !== null) {
      cancelAnimationFrame(streamRafRef.current);
      streamRafRef.current = null;
    }
    streamDeltaBufRef.current = "";
    setStreamingText("");
  }, []);

  const voice = useVoiceAssistant({
    language,
    isBusy: isGenerating,
    languageProfiles: voiceConfig?.supported_languages,
    neuralVoices: voiceConfig?.neural_voices,
    onFinalTranscript: (transcript, mode) => {
      onVoiceTranscriptRef.current(transcript, mode);
    },
  });

  const isUploadingFiles = pendingAttachments.some((p) => p.status === "uploading");
  const assistantState: AssistantState = voice.isListening
    ? "listening"
    : voice.isSpeaking
    ? "speaking"
    : voice.isTranscribing ||
      isUploadingFiles ||
      isExecutingSystemCmd ||
      voice.isTestingVoice
    ? "processing"
    : isGenerating
    ? "thinking"
    : "idle";

  const refreshConversations = useCallback(async (search?: string) => {
    try {
      const list = await chatApi.listConversations(search);
      setConversations(list);
    } catch {
      // handled gracefully
    }
  }, []);

  useEffect(() => {
    void refreshConversations(searchQuery);
  }, [refreshConversations, searchQuery]);

  useEffect(() => {
    if (!user?.id) return;
    setSystemPermissionGranted(
      localStorage.getItem(`jarvis_sys_perm_${user.id}`) === "true"
    );
  }, [user?.id]);

  useEffect(() => {
    void (async () => {
      try {
        const [h, vc, sc] = await Promise.all([
          systemApi.getHealth(),
          voiceApi.getConfig(),
          systemApi.getCapabilities(),
        ]);
        setHealth(h);
        setVoiceConfig(vc);
        setSystemCapabilities(sc);
      } catch {
        // optional telemetry
      }
    })();
  }, []);

  const handleSelectConversation = useCallback(async (id: string) => {
    try {
      const detail = await chatApi.getConversation(id);
      setActiveConvId(detail.id);
      setActiveTitle(detail.title);
      setMessages(detail.messages);
      // Keep Interface Language (EN / தமிழ்) independent from loaded conversation language
      setStatusNotice(null);
    } catch {
      setStatusNotice("Unable to load conversation.");
    }
  }, []);

  const handleNewChat = useCallback(() => {
    abortRef.current?.abort();
    voice.stopSpeaking();
    setActiveConvId(null);
    setActiveTitle("New LUNA Session");
    setMessages([]);
    setStreamingText("");
    setPendingAttachments((prev) => {
      prev.forEach((p) => {
        p.abortController?.abort();
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
      });
      return [];
    });
    setStatusNotice(null);
  }, [voice]);

  const startAttachmentUpload = useCallback(
    async (localId: string, file: File) => {
      const ctrl = new AbortController();
      setPendingAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: "uploading", progress: 2, error: undefined, abortController: ctrl }
            : item
        )
      );

      try {
        const uploaded = await filesApi.uploadFile(file, {
          conversationId: activeConvId,
          signal: ctrl.signal,
          onProgress: (pct) => {
            setPendingAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, progress: pct } : item
              )
            );
          },
        });
        setPendingAttachments((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  status: "uploaded",
                  progress: 100,
                  error: undefined,
                  uploadedFile: uploaded,
                  abortController: undefined,
                }
              : item
          )
        );
      } catch (err: unknown) {
        if (
          (err as { name?: string })?.name === "CanceledError" ||
          (err as { name?: string })?.name === "AbortError"
        ) {
          return;
        }
        const msg = extractApiErrorMessage(err, `Failed to upload ${file.name}.`);
        setPendingAttachments((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  status: "error",
                  progress: 0,
                  error: msg,
                  abortController: undefined,
                }
              : item
          )
        );
        setStatusNotice(msg);
      }
    },
    [activeConvId]
  );

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setStatusNotice(null);

      const acceptedItems: Array<{ item: PendingAttachmentItem; file: File }> = [];
      const errors: string[] = [];

      for (const file of files) {
        const dotIdx = file.name.lastIndexOf(".");
        const ext = dotIdx >= 0 ? file.name.slice(dotIdx + 1).toLowerCase() : "";
        const category = CLIENT_EXT_CATEGORY[ext];

        if (!ext || !category) {
          errors.push(`Unsupported format: ${file.name}`);
          continue;
        }
        if (file.size === 0) {
          errors.push(`Empty file skipped: ${file.name}`);
          continue;
        }
        if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
          errors.push(`${file.name} exceeds 25 MB upload limit.`);
          continue;
        }

        const isDuplicate = pendingAttachments.some(
          (p) =>
            p.status !== "error" &&
            p.filename === file.name &&
            p.sizeBytes === file.size &&
            p.file.lastModified === file.lastModified
        );
        if (isDuplicate) {
          continue;
        }

        const localId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const previewUrl = category === "image" ? URL.createObjectURL(file) : undefined;
        acceptedItems.push({
          file,
          item: {
            localId,
            file,
            filename: file.name,
            extension: ext,
            sizeBytes: file.size,
            fileCategory: category,
            previewUrl,
            status: "uploading",
            progress: 0,
          },
        });
      }

      if (errors.length > 0) {
        setStatusNotice(errors.join(" · "));
      }
      if (acceptedItems.length === 0) return;

      setPendingAttachments((prev) => [
        ...prev,
        ...acceptedItems.map((entry) => entry.item),
      ]);

      await Promise.allSettled(
        acceptedItems.map((entry) => startAttachmentUpload(entry.item.localId, entry.file))
      );
    },
    [pendingAttachments, startAttachmentUpload]
  );

  const handleRetryAttachment = useCallback(
    (localId: string) => {
      const target = pendingAttachments.find((item) => item.localId === localId);
      if (!target || target.status === "uploading") return;
      void startAttachmentUpload(localId, target.file);
    },
    [pendingAttachments, startAttachmentUpload]
  );

  const handleRemovePendingAttachment = useCallback((localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((item) => item.localId === localId);
      if (target) {
        target.abortController?.abort();
        if (target.previewUrl) URL.revokeObjectURL(target.previewUrl);
        if (target.uploadedFile?.id) {
          void filesApi.deleteFile(target.uploadedFile.id).catch(() => {});
        }
      }
      return prev.filter((item) => item.localId !== localId);
    });
  }, []);

  const handleSendMessage = useCallback(
    async (text: string, options?: { fromVoice?: boolean }) => {
      const readyItems = pendingAttachments.filter(
        (p) => p.status === "uploaded" && p.uploadedFile
      );
      const stillUploading = pendingAttachments.some((p) => p.status === "uploading");
      if (stillUploading) {
        setStatusNotice("Please wait for active file uploads to complete before sending.");
        return;
      }

      const trimmed =
        text.trim() ||
        (readyItems.length > 0
          ? `Analyze ${readyItems.length === 1 ? readyItems[0].filename : "these attached files"} cleanly.`
          : "");
      if (!trimmed || isGenerating || isSendingRef.current) return;

      // Track user script for adaptive 'auto' STT mode independently of UI language button
      voice.notifyConversationLanguage(/[\u0B80-\u0BFF]/.test(trimmed) ? "ta" : "en");

      // Handle explicit UI or Host System commands entered via text as well as voice
      if (!options?.fromVoice) {
        const textIntent = parseVoiceCommand(trimmed);
        if (textIntent.type === "command" || textIntent.type === "system") {
          runParsedIntentRef.current(textIntent, { fromVoice: false });
          return;
        }
      }

      isSendingRef.current = true;
      voice.stopSpeaking();
      setStatusNotice(null);
      setIsGenerating(true);
      resetStreamBuffer();

      const attachmentsToSend = readyItems.map((item) => item.uploadedFile!);
      // Clear sent items from pending bar while preserving any errored items for retry
      setPendingAttachments((prev) => {
        prev.forEach((p) => {
          if (p.status === "uploaded" && p.previewUrl) {
            URL.revokeObjectURL(p.previewUrl);
          }
        });
        return prev.filter((p) => p.status === "error");
      });

      const optimisticUserMsg: ChatMessage = {
        id: `temp-${Date.now()}`,
        role: "user",
        content: trimmed,
        language,
        attachments: attachmentsToSend.map((f) => ({
          file_id: f.id,
          filename: f.filename,
          content_type: f.content_type,
          file_category: f.file_category,
        })),
        created_at: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, optimisticUserMsg]);

      const controller = new AbortController();
      abortRef.current = controller;

      let resolvedConvId = activeConvId;
      let streamCompleted = false;
      const shouldSpeakReply =
        !voice.isMuted &&
        Boolean(options?.fromVoice || user?.voice_enabled || voice.voiceConversationMode);
      if (shouldSpeakReply) {
        voice.beginSpeechStream(language);
      }

      try {
        await streamChatCompletion(
          {
            conversation_id: activeConvId,
            message: trimmed,
            language,
            attachment_ids: attachmentsToSend.map((f) => f.id),
            stream: true,
          },
          {
            onMeta: (meta) => {
              resolvedConvId = meta.conversation_id;
              setActiveConvId(meta.conversation_id);
              if (meta.title) {
                setActiveTitle(meta.title);
              }
            },
            onDelta: (delta) => {
              enqueueStreamDelta(delta);
              if (shouldSpeakReply) {
                voice.pushSpeechStreamDelta(delta);
              }
            },
            onDone: (donePayload) => {
              streamCompleted = true;
              resetStreamBuffer();
              setMessages((prev) => {
                if (donePayload.user_message && prev.length > 0) {
                  return [
                    ...prev.slice(0, prev.length - 1),
                    donePayload.user_message,
                    donePayload.assistant_message,
                  ];
                }
                return [...prev, donePayload.assistant_message];
              });
              if (donePayload.title) {
                setActiveTitle(donePayload.title);
              }
              void refreshConversations(searchQuery);

              if (shouldSpeakReply) {
                voice.endSpeechStream();
              }
            },
            onError: (errMsg) => {
              resetStreamBuffer();
              voice.stopSpeaking();
              setStatusNotice(errMsg);
              if (!streamCompleted) {
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `err-${Date.now()}`,
                    role: "assistant",
                    content: `⚠️ ${errMsg}`,
                    language,
                    created_at: new Date().toISOString(),
                  },
                ]);
                if (readyItems.length > 0) {
                  setPendingAttachments((prev) => [
                    ...prev,
                    ...attachmentsToSend.map(uploadedFileToPendingItem),
                  ]);
                }
              }
            },
          },
          controller.signal
        );
      } catch (err: unknown) {
        if ((err as { name?: string }).name === "AbortError") {
          voice.stopSpeaking();
        } else {
          voice.stopSpeaking();
          setStatusNotice("Connection interrupted while streaming response.");
          if (!streamCompleted && readyItems.length > 0) {
            setPendingAttachments((prev) => [
              ...prev,
              ...attachmentsToSend.map(uploadedFileToPendingItem),
            ]);
          }
        }
      } finally {
        isSendingRef.current = false;
        setIsGenerating(false);
        abortRef.current = null;
        if (resolvedConvId && !activeConvId) {
          setActiveConvId(resolvedConvId);
        }
      }
    },
    [
      activeConvId,
      enqueueStreamDelta,
      isGenerating,
      language,
      pendingAttachments,
      refreshConversations,
      resetStreamBuffer,
      searchQuery,
      user?.voice_enabled,
      voice,
    ]
  );

  const handleRegenerate = useCallback(async () => {
    if (!activeConvId || isGenerating) return;
    voice.stopSpeaking();
    setIsGenerating(true);
    setStreamingText("");
    setStatusNotice(null);

    const controller = new AbortController();
    abortRef.current = controller;

    const shouldSpeakRegen =
      !voice.isMuted && Boolean(user?.voice_enabled || voice.voiceConversationMode);
    if (shouldSpeakRegen) {
      voice.beginSpeechStream(language);
    }

    try {
      await streamChatCompletion(
        {
          conversation_id: activeConvId,
          message: "regenerate",
          language,
          regenerate: true,
          stream: true,
        },
        {
          onDelta: (delta) => {
            enqueueStreamDelta(delta);
            if (shouldSpeakRegen) {
              voice.pushSpeechStreamDelta(delta);
            }
          },
          onDone: (donePayload) => {
            resetStreamBuffer();
            setMessages((prev) => {
              const copy = [...prev];
              if (copy.length > 0 && copy[copy.length - 1].role === "assistant") {
                copy[copy.length - 1] = donePayload.assistant_message;
              } else {
                copy.push(donePayload.assistant_message);
              }
              return copy;
            });
            if (shouldSpeakRegen) {
              voice.endSpeechStream();
            }
          },
          onError: (errMsg) => {
            resetStreamBuffer();
            voice.stopSpeaking();
            setStatusNotice(errMsg);
          },
        },
        controller.signal
      );
    } finally {
      setIsGenerating(false);
      abortRef.current = null;
    }
  }, [
    activeConvId,
    enqueueStreamDelta,
    isGenerating,
    language,
    resetStreamBuffer,
    user?.voice_enabled,
    voice,
  ]);

  const handleEditAndResend = useCallback(
    async (messageId: string, newText: string) => {
      const trimmed = newText.trim();
      if (!trimmed || !activeConvId || isGenerating || isSendingRef.current) {
        return;
      }
      const targetIndex = messages.findIndex((m) => m.id === messageId);
      if (targetIndex === -1) return;

      isSendingRef.current = true;
      voice.stopSpeaking();
      setStatusNotice(null);
      setIsGenerating(true);
      resetStreamBuffer();

      const previousMessages = messages;
      const editedUserMsg: ChatMessage = {
        ...messages[targetIndex],
        content: trimmed,
        language,
        created_at: new Date().toISOString(),
      };
      setMessages([...messages.slice(0, targetIndex), editedUserMsg]);

      const controller = new AbortController();
      abortRef.current = controller;

      let streamCompleted = false;
      const shouldSpeakEdit =
        !voice.isMuted && Boolean(user?.voice_enabled || voice.voiceConversationMode);
      if (shouldSpeakEdit) {
        voice.beginSpeechStream(language);
      }

      try {
        await streamChatCompletion(
          {
            conversation_id: activeConvId,
            message: trimmed,
            language,
            edit_message_id: messageId,
            stream: true,
          },
          {
            onDelta: (delta) => {
              enqueueStreamDelta(delta);
              if (shouldSpeakEdit) {
                voice.pushSpeechStreamDelta(delta);
              }
            },
            onDone: (donePayload) => {
              streamCompleted = true;
              resetStreamBuffer();
              setMessages((prev) => {
                if (donePayload.user_message && prev.length > 0) {
                  return [
                    ...prev.slice(0, prev.length - 1),
                    donePayload.user_message,
                    donePayload.assistant_message,
                  ];
                }
                return [...prev, donePayload.assistant_message];
              });
              if (donePayload.title) {
                setActiveTitle(donePayload.title);
              }
              void refreshConversations(searchQuery);
              if (shouldSpeakEdit) {
                voice.endSpeechStream();
              }
            },
            onError: (errMsg) => {
              resetStreamBuffer();
              voice.stopSpeaking();
              setStatusNotice(errMsg);
              if (!streamCompleted) {
                setMessages(previousMessages);
              }
            },
          },
          controller.signal
        );
      } catch (err: unknown) {
        voice.stopSpeaking();
        if ((err as { name?: string }).name !== "AbortError") {
          setStatusNotice("Connection interrupted while resending edited message.");
          if (!streamCompleted) {
            setMessages(previousMessages);
          }
        }
      } finally {
        isSendingRef.current = false;
        setIsGenerating(false);
        abortRef.current = null;
      }
    },
    [
      activeConvId,
      enqueueStreamDelta,
      isGenerating,
      language,
      messages,
      refreshConversations,
      resetStreamBuffer,
      searchQuery,
      user?.voice_enabled,
      voice,
    ]
  );

  const handleRenameConversation = useCallback(
    async (id: string, title: string) => {
      await chatApi.renameConversation(id, title);
      if (id === activeConvId) {
        setActiveTitle(title);
      }
      await refreshConversations(searchQuery);
    },
    [activeConvId, refreshConversations, searchQuery]
  );

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      await chatApi.deleteConversation(id);
      if (id === activeConvId) {
        handleNewChat();
      }
      await refreshConversations(searchQuery);
    },
    [activeConvId, handleNewChat, refreshConversations, searchQuery]
  );

  const handleClearConversation = useCallback(async () => {
    if (!activeConvId) {
      setMessages([]);
      return;
    }
    const cleared = await chatApi.clearConversation(activeConvId);
    setMessages(cleared.messages);
    await refreshConversations(searchQuery);
  }, [activeConvId, refreshConversations, searchQuery]);

  const setUserSystemPermission = useCallback(
    (granted: boolean) => {
      setSystemPermissionGranted(granted);
      if (user?.id) {
        localStorage.setItem(`jarvis_sys_perm_${user.id}`, granted ? "true" : "false");
      }
    },
    [user?.id]
  );

  const executeSystemCommand = useCallback(
    async (
      req: PendingSystemRequest,
      opts?: { permissionOverride?: boolean; confirmed?: boolean }
    ) => {
      setIsExecutingSystemCmd(true);
      try {
        const res = await systemApi.executeCommand({
          action: req.systemAction,
          target: req.target,
          permission_granted: opts?.permissionOverride ?? systemPermissionGranted,
          confirmed: Boolean(opts?.confirmed),
          language,
        });

        if (
          res.status === "permission_required" ||
          res.status === "confirmation_required"
        ) {
          setPendingSystemCommand({
            ...req,
            requiresConfirmation:
              req.requiresConfirmation || res.status === "confirmation_required",
          });
          if (req.fromVoice && !voice.isMuted) {
            voice.speakText(res.spoken_summary, language);
          }
          return;
        }

        setPendingSystemCommand(null);

        if (res.status === "executed") {
          const userMsg: ChatMessage = {
            id: `sys-u-${Date.now()}`,
            role: "user",
            content: req.raw,
            language,
            created_at: new Date().toISOString(),
          };
          const sysMsg: ChatMessage = {
            id: `sys-a-${Date.now() + 1}`,
            role: "assistant",
            content: `🛡️ **System Access Executed** (${systemCapabilities?.hostname || "Host"})\n\n${res.summary}`,
            language,
            attachments: res.attached_file
              ? [
                  {
                    file_id: res.attached_file.id,
                    filename: res.attached_file.filename,
                    content_type: res.attached_file.content_type,
                    file_category: res.attached_file.file_category,
                  },
                ]
              : [],
            created_at: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, userMsg, sysMsg]);

          if (res.attached_file) {
            setPendingAttachments((prev) => [
              ...prev,
              uploadedFileToPendingItem(res.attached_file!),
            ]);
          }
          setStatusNotice(`System Command: ${res.summary.replace(/[*`]/g, "")}`);

          if (
            !voice.isMuted &&
            (req.fromVoice || user?.voice_enabled || voice.voiceConversationMode)
          ) {
            voice.speakText(res.spoken_summary, language);
          } else {
            voice.resumeHandsFreeIfNeeded();
          }
          return;
        }

        // Blocked
        setStatusNotice(res.summary);
        if (req.fromVoice && !voice.isMuted) {
          voice.speakText(res.spoken_summary, language);
        }
      } catch (err: unknown) {
        setStatusNotice(
          extractApiErrorMessage(err, "Failed to execute host system command.")
        );
      } finally {
        setIsExecutingSystemCmd(false);
      }
    },
    [
      language,
      systemCapabilities?.hostname,
      systemPermissionGranted,
      user?.voice_enabled,
      voice,
    ]
  );

  const runParsedIntent = useCallback(
    (intent: ParsedVoiceIntent, opts: { fromVoice: boolean }): boolean => {
      const speakConfirmation = (enText: string, taText: string, lang = language) => {
        const msg = lang === "ta" ? taText : enText;
        setStatusNotice(`Voice Command: ${msg}`);
        if (!voice.isMuted && (opts.fromVoice || user?.voice_enabled)) {
          voice.speakText(msg, lang);
        } else if (opts.fromVoice) {
          voice.resumeHandsFreeIfNeeded();
        }
      };

      if (intent.type === "system") {
        const req: PendingSystemRequest = {
          systemAction: intent.systemAction,
          target: intent.target,
          label: intent.label,
          requiresConfirmation: intent.requiresConfirmation,
          fromVoice: opts.fromVoice,
          raw: intent.raw,
        };
        if (!systemPermissionGranted || intent.requiresConfirmation) {
          setPendingSystemCommand(req);
          const askText =
            language === "ta"
              ? `${intent.label} செய்ய கணினி அனுமதி தேவை. அனுமதி அல்லது வேண்டாம் என்று கூறுங்கள்.`
              : `System permission required to ${intent.label.toLowerCase()}. Please allow or deny.`;
          setStatusNotice(`Permission Requested: ${intent.label}`);
          if (opts.fromVoice && !voice.isMuted) {
            voice.armWakeFollowUp();
            voice.speakText(askText, language);
          }
          return true;
        }
        void executeSystemCommand(req, {
          permissionOverride: true,
          confirmed: !intent.requiresConfirmation,
        });
        return true;
      }

      if (intent.type === "command") {
        switch (intent.action) {
          case "grant_system_access":
            setUserSystemPermission(true);
            speakConfirmation(
              "System access permission authorized for this host, Sir.",
              "இந்தக் கணினிக்கான அணுகல் அனுமதி வழங்கப்பட்டது."
            );
            return true;
          case "revoke_system_access":
            setUserSystemPermission(false);
            setPendingSystemCommand(null);
            speakConfirmation(
              "System access permission revoked. Host actions are now locked.",
              "கணினி அணுகல் அனுமதி திரும்பப் பெறப்பட்டது."
            );
            return true;
          case "new_chat":
            handleNewChat();
            speakConfirmation("Started a new conversation, Sir.", "புதிய உரையாடல் தொடங்கப்பட்டது.");
            return true;
          case "clear_chat":
            void handleClearConversation();
            speakConfirmation("Conversation cleared, Sir.", "உரையாடல் அழிக்கப்பட்டது.");
            return true;
          case "regenerate":
            if (activeConvId) {
              setStatusNotice("Voice Command: Regenerating response...");
              void handleRegenerate();
            } else {
              speakConfirmation("There is no conversation to regenerate yet.", "மீண்டும் உருவாக்க உரையாடல் இல்லை.");
            }
            return true;
          case "repeat_last": {
            const lastMsg = [...messages].reverse().find((m) => m.role === "assistant");
            if (lastMsg) {
              setStatusNotice("Voice Command: Repeating last response");
              voice.speakText(lastMsg.content, lastMsg.language || language);
            } else {
              speakConfirmation("No response available to repeat yet.", "திரும்ப வாசிக்க பதில் இல்லை.");
            }
            return true;
          }
          case "stop":
            abortRef.current?.abort();
            voice.stopSpeaking();
            voice.stopListening(true);
            setStatusNotice("Voice Command: Stopped audio & microphone.");
            return true;
          case "mute":
            if (!voice.isMuted) {
              voice.toggleMute();
            } else {
              voice.stopSpeaking();
            }
            setStatusNotice("Voice Command: Audio muted.");
            voice.resumeHandsFreeIfNeeded();
            return true;
          case "unmute":
            if (voice.isMuted) {
              voice.toggleMute();
            }
            setStatusNotice("Voice Command: Audio unmuted.");
            voice.speakText(
              language === "ta" ? "ஒலி இயக்கப்பட்டது." : "Voice output restored, Sir.",
              language
            );
            return true;
          case "switch_language": {
            const msg =
              "Automatic language detection is active, Sir — simply speak or type naturally in English, Tamil, or Tanglish.";
            setStatusNotice(`Voice Command: ${msg}`);
            if (!voice.isMuted) {
              voice.speakText(msg, "en");
            } else {
              voice.resumeHandsFreeIfNeeded();
            }
            return true;
          }
          case "enable_voice_loop":
            voice.setVoiceConversationMode(true);
            speakConfirmation(
              "Continuous voice loop enabled, Sir.",
              "தொடர் குரல் உரையாடல் இயக்கப்பட்டது."
            );
            return true;
          case "disable_voice_loop":
            voice.setVoiceConversationMode(false);
            setStatusNotice("Voice Command: Continuous voice loop disabled.");
            if (!voice.isMuted) {
              voice.speakText(
                language === "ta"
                  ? "தொடர் குரல் உரையாடல் நிறுத்தப்பட்டது."
                  : "Voice loop disabled.",
                language
              );
            }
            return true;
          case "open_profile":
            setProfileOpen(true);
            speakConfirmation("Opening your operator profile.", "உங்கள் சுயவிவரம் திறக்கப்பட்டது.");
            return true;
          case "close_profile":
            setProfileOpen(false);
            speakConfirmation("Profile closed.", "சுயவிவரம் மூடப்பட்டது.");
            return true;
          case "test_voice":
            setStatusNotice("Voice Command: Testing neural voice clarity");
            voice.testVoice();
            return true;
          case "help":
            setShowVoiceCommands(true);
            speakConfirmation(
              "You can say or type system commands like System status, Open notepad, Open youtube, Volume up, Take screenshot, or chat commands like Switch to Tamil and New chat.",
              "கணினி நிலை, நோட்பேட் திற, ஸ்கிரீன்ஷாட் எடு, ஒலியை உயர்த்து, புதிய உரையாடல், தமிழ் போன்ற குரல் மற்றும் உரை கட்டளைகளைப் பயன்படுத்தலாம்."
            );
            return true;
        }
      }

      return false;
    },
    [
      activeConvId,
      executeSystemCommand,
      handleClearConversation,
      handleNewChat,
      handleRegenerate,
      language,
      messages,
      setUserSystemPermission,
      systemPermissionGranted,
      user?.voice_enabled,
      voice,
    ]
  );

  runParsedIntentRef.current = runParsedIntent;

  const handleVoiceTranscript = useCallback(
    (transcript: string, mode: VoiceListenMode) => {
      const normalizedApproval = transcript.trim().toLowerCase().replace(/[.!?।]+$/g, "");
      if (pendingSystemCommand) {
        if (
          /^(allow|allow once|yes|confirm|approve|always allow|grant permission|அனுமதி|சரி|ஆம்)$/.test(
            normalizedApproval
          )
        ) {
          const alwaysAllow =
            /^(always allow|grant permission)$/.test(normalizedApproval) &&
            pendingSystemCommand.systemAction !== "lock_screen";
          if (alwaysAllow) {
            setUserSystemPermission(true);
          }
          void executeSystemCommand(pendingSystemCommand, {
            permissionOverride: true,
            confirmed: true,
          });
          return;
        }
        if (/^(deny|cancel|no|reject|stop|வேண்டாம்|நிறுத்து|இல்லை)$/.test(normalizedApproval)) {
          setPendingSystemCommand(null);
          setStatusNotice("System command denied by operator.");
          if (!voice.isMuted) {
            voice.speakText(
              language === "ta" ? "கட்டளை ரத்து செய்யப்பட்டது." : "Understood, Sir. Command cancelled.",
              language
            );
          }
          return;
        }
      }

      const intent = parseVoiceCommand(transcript);

      // In passive wake-word mode, ignore background speech without a wake phrase
      if (
        mode === "wake" &&
        !intent.hasWakeWord &&
        !(
          intent.type === "command" &&
          (intent.action === "stop" || intent.action === "disable_voice_loop")
        )
      ) {
        voice.resumeHandsFreeIfNeeded();
        return;
      }

      if (intent.type === "wake_only") {
        const promptMsg =
          language === "ta"
            ? "சொல்லுங்கள் சார், நான் கேட்டுக்கொண்டிருக்கிறேன்."
            : "At your service, Sir. Go ahead.";
        setStatusNotice(
          language === "ta"
            ? "லூனா தயார் — கேள்வி அல்லது கட்டளை கூறவும்."
            : "LUNA awake — listening for your command..."
        );
        voice.armWakeFollowUp();
        if (!voice.isMuted) {
          voice.speakText(promptMsg, language);
        } else {
          voice.resumeHandsFreeIfNeeded();
        }
        return;
      }

      if (runParsedIntent(intent, { fromVoice: true })) {
        return;
      }

      if (intent.type === "query" && intent.text) {
        void handleSendMessage(intent.text, { fromVoice: true });
      }
    },
    [
      executeSystemCommand,
      handleSendMessage,
      language,
      pendingSystemCommand,
      runParsedIntent,
      setUserSystemPermission,
      voice,
    ]
  );

  onVoiceTranscriptRef.current = handleVoiceTranscript;

  const handleSelectConversationProp = useCallback(
    (id: string) => {
      void handleSelectConversation(id);
    },
    [handleSelectConversation]
  );
  const handleOpenProfile = useCallback(() => setProfileOpen(true), []);
  const handleCloseMobile = useCallback(() => setSidebarOpenMobile(false), []);
  const handleLogoutProp = useCallback(() => void logout(), [logout]);
  const handleStopGenerating = useCallback(() => abortRef.current?.abort(), []);
  const handleToggleVoiceMode = useCallback(
    () => voice.setVoiceConversationMode(!voice.voiceConversationMode),
    [voice]
  );

  if (!user) return null;

  return (
    <div className="flex h-screen w-screen overflow-hidden hud-grid-bg bg-slate-50 dark:bg-[#030712]">
      <Sidebar
        user={user}
        uiLanguage={language}
        conversations={conversations}
        activeConversationId={activeConvId}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSelectConversation={handleSelectConversationProp}
        onNewChat={handleNewChat}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        onOpenProfile={handleOpenProfile}
        onLogout={handleLogoutProp}
        isOpenMobile={sidebarOpenMobile}
        onCloseMobile={handleCloseMobile}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Holographic Telemetry Bar */}
        <header className="flex items-center justify-between border-b border-slate-200 dark:border-cyan-500/20 bg-white/85 dark:bg-slate-950/65 px-4 py-2.5 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpenMobile(true)}
              className="lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </Button>

            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "h-2.5 w-2.5 rounded-full",
                  assistantState === "idle" && "bg-sky-500 dark:bg-cyan-400",
                  assistantState === "listening" && "bg-emerald-400 animate-ping",
                  assistantState === "thinking" && "bg-indigo-400 animate-pulse",
                  assistantState === "processing" && "bg-cyan-300 animate-ping",
                  assistantState === "speaking" && "bg-sky-400 dark:bg-sky-300 animate-pulse"
                )}
              />
              <span className="font-mono text-xs tracking-wider text-sky-700 dark:text-cyan-200">
                {STATE_LABEL[assistantState]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Theme Switcher */}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
              className="text-slate-600 dark:text-cyan-300 hover:bg-slate-200/70 dark:hover:bg-cyan-500/15"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </Button>

            <Badge
              variant={health?.gemini_configured ? "emerald" : "amber"}
              className="hidden md:inline-flex"
            >
              <Sparkles className="h-3 w-3" />
              {health?.gemini_configured ? health.gemini_model : "API Key Needed"}
            </Badge>

            <Button
              type="button"
              variant="hud"
              size="sm"
              onClick={() => setProfileOpen(true)}
              title={`Signed in as ${user.email}`}
              className="gap-2"
            >
              {user.avatar_url ? (
                <img
                  src={user.avatar_url}
                  alt={user.full_name}
                  referrerPolicy="no-referrer"
                  className="h-4 w-4 rounded-full object-cover"
                />
              ) : (
                <User className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {language === "ta"
                  ? `மீண்டும் வருக, ${user.full_name}`
                  : `Welcome back, ${user.full_name}`}
              </span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void logout()}
              title={`Sign out (${user.email}) to switch account`}
              className="text-slate-300 hover:bg-red-500/15 hover:text-red-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden md:inline">
                {language === "ta" ? "வெளியேறு" : "Sign Out"}
              </span>
            </Button>
          </div>
        </header>

        {/* Status / Error Banner */}
        {(statusNotice || voice.voiceError) && (() => {
          const bannerText = statusNotice || voice.voiceError || "";
          const isVoiceCmdNotice =
            !voice.voiceError &&
            (bannerText.startsWith("Voice Command:") ||
              bannerText.startsWith("System Command:") ||
              bannerText.startsWith("Permission Requested:") ||
              bannerText.startsWith("LUNA") ||
              bannerText.startsWith("லூனா"));
          return (
            <div
              className={cn(
                "border-b px-4 py-2 text-xs flex items-center justify-between",
                isVoiceCmdNotice
                  ? "border-cyan-500/30 bg-cyan-500/10 text-cyan-200"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-200"
              )}
            >
              <span>{bannerText}</span>
              <button
                type="button"
                onClick={() => {
                  setStatusNotice(null);
                  voice.clearVoiceError();
                }}
                className={cn(
                  "underline ml-4",
                  isVoiceCmdNotice ? "text-cyan-300" : "text-amber-300"
                )}
              >
                Dismiss
              </button>
            </div>
          );
        })()}

        {/* Main Split Workspace: 3D Hologram Core + AI Chat Console */}
        <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-3 sm:p-4 xl:grid-cols-12">
          {/* 3D LUNA Assistant Stage */}
          <section className="relative flex flex-col justify-between rounded-2xl hud-glass-bright p-4 xl:col-span-4 min-h-[260px] xl:min-h-0">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-cyan-400">
                  Holographic Core
                </p>
                <h2 className="font-display text-sm font-semibold tracking-wider text-slate-900 dark:text-slate-100">
                  LIVING NEURAL CORE
                </h2>
              </div>
              <Badge variant="cyan">
                <Activity className="h-3 w-3" />
                {assistantState.toUpperCase()}
              </Badge>
            </div>

            <div className="relative my-1 flex-1 min-h-[190px]">
              <Suspense
                fallback={
                  <div className="flex h-full w-full items-center justify-center">
                    <div className="h-28 w-28 rounded-full border-2 border-cyan-400/50 bg-cyan-500/10 shadow-neon-cyan animate-pulse" />
                  </div>
                }
              >
                <LazyJarvisOrb
                  state={assistantState}
                  audioLevel={voice.audioLevel}
                  waveformBins={voice.waveformBins}
                  className="h-full w-full"
                />
              </Suspense>
            </div>

            <div className="space-y-3 border-t border-cyan-500/20 pt-3">
              <AudioWaveform bins={voice.waveformBins} state={assistantState} />

              {/* Fixed Single Male Neural Voice Card + Multilingual Mic Input */}
              <div className="space-y-2.5">
                <div className="rounded-xl border border-sky-500/25 dark:border-cyan-500/25 bg-white/80 dark:bg-slate-950/75 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-sky-600 dark:text-cyan-400">
                      VOICE ASSISTANT
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 font-mono text-[10px] font-medium",
                        voice.isTestingVoice
                          ? "text-cyan-500 dark:text-cyan-300"
                          : voice.isMuted
                          ? "text-amber-500 dark:text-amber-300"
                          : "text-emerald-600 dark:text-emerald-400"
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          voice.isTestingVoice
                            ? "bg-cyan-400 animate-ping"
                            : voice.isMuted
                            ? "bg-amber-400"
                            : "bg-emerald-400"
                        )}
                      />
                      Status:{" "}
                      {voice.isTestingVoice
                        ? "Testing..."
                        : voice.isSpeaking
                        ? "Speaking"
                        : voice.isMuted
                        ? "Muted"
                        : "Active"}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <p className="truncate font-display text-xs font-semibold tracking-wide text-slate-900 dark:text-cyan-100">
                      LUNA PREMIUM FEMALE VOICE
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void voice.testVoice()}
                      title="Test production English & Tamil female voice clarity"
                      className="h-7 shrink-0 px-2.5 font-mono text-[10px] tracking-wider"
                    >
                      <Volume2
                        className={cn(
                          "h-3.5 w-3.5 text-sky-600 dark:text-cyan-300",
                          voice.isTestingVoice && "animate-pulse"
                        )}
                      />
                      {voice.isTestingVoice
                        ? language === "ta"
                          ? "மீளச்சோதனை..."
                          : "TESTING..."
                        : language === "ta"
                        ? "குரல் சோதனை"
                        : "TEST VOICE"}
                    </Button>
                  </div>
                </div>

                <div className="rounded-xl border border-sky-500/20 dark:border-cyan-500/20 bg-white/80 dark:bg-slate-950/75 px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-sky-600 dark:text-cyan-400">
                      MIC INPUT
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 font-mono text-[10px] font-medium",
                        !voice.sttSupported
                          ? "text-amber-500 dark:text-amber-300"
                          : voice.isTranscribing
                          ? "text-indigo-500 dark:text-indigo-300"
                          : voice.isListening
                          ? "text-cyan-500 dark:text-cyan-300"
                          : "text-emerald-600 dark:text-emerald-400"
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          !voice.sttSupported
                            ? "bg-amber-400"
                            : voice.isTranscribing || voice.isListening
                            ? "bg-cyan-400 animate-ping"
                            : "bg-emerald-400"
                        )}
                      />
                      Status:{" "}
                      {!voice.sttSupported
                        ? "Unavailable"
                        : voice.isTranscribing
                        ? "Detecting..."
                        : voice.isListening
                        ? voice.listenMode === "wake"
                          ? "Wake Standby"
                          : "Listening"
                        : "Active"}
                    </span>
                  </div>
                  <p className="mt-1 font-display text-xs font-semibold tracking-wide text-slate-900 dark:text-cyan-100">
                    SMART AUTO-DETECT
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant={voice.isListening ? "default" : "hud"}
                  size="sm"
                  onClick={voice.toggleListening}
                  disabled={!voice.sttSupported || voice.isTranscribing}
                >
                  <Mic className="h-3.5 w-3.5" />
                  {voice.isTranscribing
                    ? language === "ta"
                      ? "பகுப்பாய்வு..."
                      : "Processing..."
                    : voice.isListening
                    ? language === "ta"
                      ? "நிறுத்து"
                      : "Stop Mic"
                    : language === "ta"
                    ? "குரல் கட்டளை"
                    : "Voice Command"}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    voice.setVoiceConversationMode(!voice.voiceConversationMode)
                  }
                  className={cn(
                    voice.voiceConversationMode &&
                      "border-cyan-400 bg-cyan-500/20 text-cyan-100 shadow-neon-cyan"
                  )}
                  title="Hands-free continuous conversation loop"
                >
                  <Radio className="h-3.5 w-3.5" />
                  {voice.voiceConversationMode ? "Loop: ON" : "Loop: OFF"}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!voice.sttSupported}
                  onClick={() => voice.setWakeWordEnabled(!voice.wakeWordEnabled)}
                  className={cn(
                    voice.wakeWordEnabled &&
                      "border-emerald-400/70 bg-emerald-500/15 text-emerald-200"
                  )}
                  title='Listen hands-free for "Hey LUNA" or "லூனா"'
                >
                  <Headphones className="h-3.5 w-3.5" />
                  {voice.wakeWordEnabled ? "Hey LUNA: ON" : "Hey LUNA"}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowVoiceCommands((prev) => !prev)}
                  className={cn(
                    showVoiceCommands &&
                      "border-cyan-400/60 bg-cyan-500/15 text-cyan-100"
                  )}
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  {language === "ta" ? "கட்டளைகள்" : "Commands"}
                </Button>
              </div>

              {showVoiceCommands && (
                <div className="rounded-xl border border-cyan-500/30 bg-slate-950/90 p-2.5 text-[11px] space-y-1.5">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-cyan-400">
                    {language === "ta"
                      ? "குரல் கட்டளைகள் (தமிழ் / EN)"
                      : "Supported Voice Commands"}
                  </p>
                  <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                    {VOICE_COMMAND_EXAMPLES[language].map((item) => (
                      <div key={item.cmd} className="flex flex-col">
                        <span className="font-mono text-cyan-200">{item.cmd}</span>
                        <span className="text-[10px] text-slate-400">{item.desc}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
                <button
                  type="button"
                  onClick={() => {
                    const next = !systemPermissionGranted;
                    setUserSystemPermission(next);
                    setStatusNotice(
                      next
                        ? `System Command: Host access authorized for ${systemCapabilities?.hostname || "this PC"}.`
                        : "System access permission revoked."
                    );
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 transition-colors",
                    systemPermissionGranted
                      ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                  )}
                  title="Toggle host system access permission for local apps, telemetry, volume, and screenshots"
                >
                  {systemPermissionGranted ? (
                    <ShieldCheck className="h-3 w-3" />
                  ) : (
                    <ShieldAlert className="h-3 w-3" />
                  )}
                  SYS: {systemPermissionGranted ? "AUTHORIZED" : "ASK PERMISSION"}
                </button>
                <span>
                  DB: {health?.database_connected ? "FIREBASE OK" : "CHECK FIREBASE"}
                </span>
              </div>
            </div>
          </section>

          {/* AI Chat Console */}
          <div className="min-h-0 flex-1 xl:col-span-8">
            <ChatPanel
              conversationTitle={activeTitle}
              userName={user.full_name}
              messages={messages}
              streamingText={streamingText}
              isGenerating={isGenerating}
              assistantState={assistantState}
              language={language}
              pendingAttachments={pendingAttachments}
              isListening={voice.isListening}
              isSpeaking={voice.isSpeaking}
              isMuted={voice.isMuted}
              voiceConversationMode={voice.voiceConversationMode}
              wakeWordEnabled={voice.wakeWordEnabled}
              listenMode={voice.listenMode}
              interimTranscript={voice.interimTranscript}
              sttSupported={voice.sttSupported}
              onUploadFiles={handleUploadFiles}
              onRetryAttachment={handleRetryAttachment}
              onRemovePendingAttachment={handleRemovePendingAttachment}
              onSendMessage={handleSendMessage}
              onStopGenerating={handleStopGenerating}
              onRegenerate={handleRegenerate}
              onEditAndResend={handleEditAndResend}
              onClearConversation={handleClearConversation}
              onToggleListening={voice.toggleListening}
              onToggleMute={voice.toggleMute}
              onToggleVoiceConversationMode={handleToggleVoiceMode}
              onSpeakMessage={voice.speakText}
              onStopSpeaking={voice.stopSpeaking}
            />
          </div>
        </main>
      </div>

      <ProfileModal
        open={profileOpen}
        onOpenChange={setProfileOpen}
        user={user}
        onSave={updateProfile}
        onLogout={logout}
      />

      {/* Permission Gate Dialog for Host System Commands */}
      <Dialog
        open={Boolean(pendingSystemCommand)}
        onOpenChange={(open) => {
          if (!open) setPendingSystemCommand(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-cyan-200">
              <Monitor className="h-5 w-5 text-cyan-400" />
              Host System Access Permission
            </DialogTitle>
            <DialogDescription>
              LUNA is requesting permission to run a safe command on{" "}
              <span className="font-mono text-cyan-300">
                {systemCapabilities?.hostname || "this system"}
              </span>{" "}
              ({systemCapabilities?.os_name || "Local Host"}).
            </DialogDescription>
          </DialogHeader>

          {pendingSystemCommand && (
            <div className="space-y-4">
              <div className="rounded-xl border border-cyan-500/30 bg-slate-950/80 p-3.5 space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-cyan-400">
                  Requested Command ({pendingSystemCommand.systemAction})
                </p>
                <p className="text-sm font-medium text-slate-100">
                  {pendingSystemCommand.label}
                </p>
                <p className="font-mono text-xs text-slate-400">
                  Input: &ldquo;{pendingSystemCommand.raw}&rdquo;
                </p>
              </div>

              <p className="text-[11px] text-slate-400">
                Only allowlisted actions (system telemetry, approved apps, browser URLs,
                volume/media keys, user folders, and screenshots) are permitted. You can
                revoke access anytime via the <span className="text-cyan-300">SYS</span>{" "}
                badge or by saying &ldquo;Revoke system access&rdquo;.
              </p>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isExecutingSystemCmd}
                  onClick={() => {
                    setPendingSystemCommand(null);
                    setStatusNotice("System command denied by operator.");
                  }}
                >
                  Deny
                </Button>
                <Button
                  type="button"
                  variant="hud"
                  size="sm"
                  disabled={isExecutingSystemCmd}
                  onClick={() =>
                    void executeSystemCommand(pendingSystemCommand, {
                      permissionOverride: true,
                      confirmed: true,
                    })
                  }
                >
                  Allow Once
                </Button>
                {pendingSystemCommand.systemAction !== "lock_screen" && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={isExecutingSystemCmd}
                    onClick={() => {
                      setUserSystemPermission(true);
                      void executeSystemCommand(pendingSystemCommand, {
                        permissionOverride: true,
                        confirmed: true,
                      });
                    }}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Always Allow System Access
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};
