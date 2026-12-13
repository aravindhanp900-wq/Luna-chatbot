import axios from "axios";
import type {
  AuthResponse,
  ChatCompletionRequestPayload,
  ConversationDetail,
  ConversationSummary,
  HealthStatus,
  LanguageCode,
  UploadedFile,
  UserProfile,
  VoiceConfig,
  SystemCapabilities,
  SystemExecuteResult,
  SystemActionName,
} from "@/types/api-helpers";
export type {
  AuthResponse,
  ConversationDetail,
  ConversationSummary,
  HealthStatus,
  LanguageCode,
  UploadedFile,
  UserProfile,
  VoiceConfig,
} from "@/types/index";

const rawApiBase = import.meta.env.VITE_API_BASE_URL || "/api";
// Normalize localhost -> 127.0.0.1 on Windows to avoid IPv6 ::1 ECONNREFUSED errors
const API_BASE_URL = rawApiBase.replace(
  "://localhost:8000",
  "://127.0.0.1:8000"
);
const TOKEN_STORAGE_KEY = "jarvis_access_token";
const USER_STORAGE_KEY = "jarvis_user_profile";

export function extractApiErrorMessage(
  err: unknown,
  fallback = "Request failed. Please verify backend status."
): string {
  const axiosErr = err as {
    code?: string;
    message?: string;
    response?: {
      status?: number;
      data?: {
        detail?: string | Array<{ msg?: string; loc?: Array<string | number> }>;
      };
    };
  };

  if (!axiosErr?.response) {
    if (axiosErr?.code === "ERR_NETWORK" || axiosErr?.message === "Network Error") {
      return `Cannot reach LUNA AI backend (${API_BASE_URL}). Ensure the API service is running.`;
    }
    return axiosErr?.message || fallback;
  }

  const detail = axiosErr.response.data?.detail;
  if (typeof detail === "string" && detail.trim()) {
    return detail;
  }
  if (Array.isArray(detail) && detail.length > 0) {
    return detail
      .map((item) => item.msg || "Validation error")
      .join(" · ");
  }
  return axiosErr.message || fallback;
}

export function getStoredUser(): UserProfile | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    return parsed?.id && parsed?.email ? parsed : null;
  } catch {
    return null;
  }
}

export function setStoredUser(user: UserProfile | null): void {
  if (user) {
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(USER_STORAGE_KEY);
  }
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
});

apiClient.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (res) => res,
  (err) => {
    const reqUrl = String(err?.config?.url || "");
    const isAuthCredentialCall =
      reqUrl.includes("/auth/login") || reqUrl.includes("/auth/register");
    if (err.response?.status === 401 && !isAuthCredentialCall) {
      window.dispatchEvent(new CustomEvent("jarvis:unauthorized"));
    }
    return Promise.reject(err);
  }
);

export const authApi = {
  async register(payload: {
    full_name: string;
    email: string;
    password: string;
    preferred_language: LanguageCode;
  }): Promise<AuthResponse> {
    const { data } = await apiClient.post<AuthResponse>("/auth/register", payload);
    return data;
  },

  async login(payload: { email: string; password: string }): Promise<AuthResponse> {
    const { data } = await apiClient.post<AuthResponse>("/auth/login", payload);
    return data;
  },

  async googleLogin(idToken: string): Promise<AuthResponse> {
    const { data } = await apiClient.post<AuthResponse>("/auth/google", {
      id_token: idToken,
    });
    return data;
  },

  async getMe(): Promise<UserProfile> {
    const { data } = await apiClient.get<UserProfile>("/auth/me");
    return data;
  },

  async updateMe(payload: {
    full_name?: string;
    preferred_language?: LanguageCode;
    voice_enabled?: boolean;
  }): Promise<UserProfile> {
    const { data } = await apiClient.put<UserProfile>("/auth/me", payload);
    return data;
  },

  async logout(): Promise<void> {
    try {
      await apiClient.post("/auth/logout");
    } catch {
      // Ignore network error on client-side logout
    }
  },
};

export const chatApi = {
  async listConversations(search?: string): Promise<ConversationSummary[]> {
    const { data } = await apiClient.get<ConversationSummary[]>(
      "/chat/conversations",
      { params: search ? { search } : undefined }
    );
    return data;
  },

  async createConversation(payload: {
    title?: string;
    language: LanguageCode;
  }): Promise<ConversationDetail> {
    const { data } = await apiClient.post<ConversationDetail>(
      "/chat/conversations",
      payload
    );
    return data;
  },

  async getConversation(id: string): Promise<ConversationDetail> {
    const { data } = await apiClient.get<ConversationDetail>(
      `/chat/conversations/${id}`
    );
    return data;
  },

  async renameConversation(
    id: string,
    title: string
  ): Promise<ConversationSummary> {
    const { data } = await apiClient.patch<ConversationSummary>(
      `/chat/conversations/${id}`,
      { title }
    );
    return data;
  },

  async deleteConversation(id: string): Promise<void> {
    await apiClient.delete(`/chat/conversations/${id}`);
  },

  async clearConversation(id: string): Promise<ConversationDetail> {
    const { data } = await apiClient.post<ConversationDetail>(
      `/chat/conversations/${id}/clear`
    );
    return data;
  },
};

export interface StreamCallbacks {
  onMeta?: (meta: {
    conversation_id: string;
    title?: string | null;
    user_message_id?: string | null;
  }) => void;
  onDelta: (text: string) => void;
  onDone: (payload: {
    conversation_id: string;
    title?: string | null;
    user_message?: import("@/types/index").ChatMessage | null;
    assistant_message: import("@/types/index").ChatMessage;
  }) => void;
  onError: (message: string) => void;
}

export async function streamChatCompletion(
  payload: ChatCompletionRequestPayload,
  callbacks: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const token = getStoredToken();
  const response = await fetch(`${API_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ ...payload, stream: true }),
    signal,
  });

  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent("jarvis:unauthorized"));
    callbacks.onError("Session expired. Please log in again.");
    return;
  }

  if (!response.ok || !response.body) {
    let errText = `Request failed (${response.status})`;
    try {
      const json = await response.json();
      errText = json.detail || errText;
    } catch {
      // ignore parse failure
    }
    callbacks.onError(errText);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const events = buffer.split("\n\n");
    buffer = events.pop() || "";

    for (const rawEvent of events) {
      const line = rawEvent
        .split("\n")
        .find((l) => l.startsWith("data:"));
      if (!line) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;

      try {
        const parsed = JSON.parse(jsonStr);
        if (parsed.type === "meta") {
          callbacks.onMeta?.(parsed);
        } else if (parsed.type === "delta" && parsed.text) {
          callbacks.onDelta(parsed.text);
        } else if (parsed.type === "done") {
          callbacks.onDone(parsed);
        } else if (parsed.type === "error") {
          callbacks.onError(parsed.detail || "AI generation error.");
        }
      } catch {
        // Ignore malformed SSE fragment
      }
    }
  }
}

export const filesApi = {
  async uploadFile(
    file: File,
    options?: {
      conversationId?: string | null;
      onProgress?: (percent: number) => void;
      signal?: AbortSignal;
    }
  ): Promise<UploadedFile> {
    const formData = new FormData();
    formData.append("file", file);
    if (options?.conversationId) {
      formData.append("conversation_id", options.conversationId);
    }
    const { data } = await apiClient.post<UploadedFile>("/files/upload", formData, {
      timeout: 90000,
      signal: options?.signal,
      onUploadProgress: (evt) => {
        if (options?.onProgress && evt.total && evt.total > 0) {
          const pct = Math.min(99, Math.round((evt.loaded * 100) / evt.total));
          options.onProgress(pct);
        }
      },
    });
    options?.onProgress?.(100);
    return data;
  },

  async listFiles(): Promise<UploadedFile[]> {
    const { data } = await apiClient.get<UploadedFile[]>("/files");
    return data;
  },

  async listConversationFiles(conversationId: string): Promise<UploadedFile[]> {
    const { data } = await apiClient.get<UploadedFile[]>(
      `/files/conversation/${conversationId}`
    );
    return data;
  },

  async getFile(fileId: string): Promise<UploadedFile> {
    const { data } = await apiClient.get<UploadedFile>(`/files/${fileId}`);
    return data;
  },

  async deleteFile(fileId: string): Promise<void> {
    await apiClient.delete(`/files/${fileId}`);
  },
};

export const voiceApi = {
  async getConfig(): Promise<VoiceConfig> {
    const { data } = await apiClient.get<VoiceConfig>("/voice/config");
    return data;
  },

  async synthesizeSpeech(
    payload: {
      text: string;
      language: LanguageCode;
      voice_id?: string;
      rate?: string;
    },
    signal?: AbortSignal
  ): Promise<Blob> {
    const { data } = await apiClient.post<Blob>("/voice/tts", payload, {
      responseType: "blob",
      timeout: 25000,
      signal,
    });
    return data;
  },

  async transcribeAudio(
    audioBlob: Blob,
    signal?: AbortSignal
  ): Promise<{
    transcript: string;
    detected_style: string;
    detected_language?: LanguageCode;
  }> {
    const formData = new FormData();
    formData.append("file", audioBlob, "voice_input.webm");
    const { data } = await apiClient.post<{
      transcript: string;
      detected_style: string;
      detected_language?: LanguageCode;
    }>("/voice/transcribe", formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 30000,
      signal,
    });
    return data;
  },
};

export const systemApi = {
  async getHealth(): Promise<HealthStatus> {
    const { data } = await apiClient.get<HealthStatus>("/health");
    return data;
  },

  async getCapabilities(): Promise<SystemCapabilities> {
    const { data } = await apiClient.get<SystemCapabilities>("/system/capabilities");
    return data;
  },

  async executeCommand(payload: {
    action: SystemActionName;
    target?: string;
    permission_granted: boolean;
    confirmed?: boolean;
    language: LanguageCode;
  }): Promise<SystemExecuteResult> {
    const { data } = await apiClient.post<SystemExecuteResult>("/system/execute", payload);
    return data;
  },
};
