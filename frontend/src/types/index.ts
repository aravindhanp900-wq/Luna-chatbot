export type LanguageCode = "en" | "ta";

export type AssistantState = "idle" | "listening" | "thinking" | "speaking" | "processing";

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  avatar_url?: string | null;
  auth_provider?: "password" | "google";
  preferred_language: LanguageCode;
  voice_enabled: boolean;
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: UserProfile;
}

export type FileCategory =
  | "image"
  | "pdf"
  | "text"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "code"
  | "archive"
  | "audio"
  | "video";

export interface MessageAttachment {
  file_id: string;
  filename: string;
  content_type: string;
  file_category: FileCategory;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  language: LanguageCode;
  attachments?: MessageAttachment[];
  created_at: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  language: LanguageCode;
  message_count: number;
  last_message_preview: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail {
  id: string;
  title: string;
  language: LanguageCode;
  messages: ChatMessage[];
  created_at: string;
  updated_at: string;
}

export interface UploadedFile {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  file_category: FileCategory;
  processing_status?: string;
  conversation_id?: string | null;
  extracted_preview?: string | null;
  created_at: string;
}

export interface PendingAttachmentItem {
  localId: string;
  file: File;
  filename: string;
  extension: string;
  sizeBytes: number;
  fileCategory: FileCategory;
  previewUrl?: string;
  status: "uploading" | "uploaded" | "error";
  progress: number;
  error?: string;
  uploadedFile?: UploadedFile;
  abortController?: AbortController;
}

export interface VoiceLanguageProfile {
  code: LanguageCode;
  bcp47: string;
  label: string;
  native_label: string;
  preferred_voice_keywords: string[];
}

export interface VoiceOption {
  id: string;
  name: string;
  language: LanguageCode;
  locale: string;
  gender: string;
  provider: "neural" | "browser";
}

export interface VoiceConfig {
  mode: "web_speech_api" | "gemini_live_api";
  gemini_live_ready: boolean;
  gemini_live_model: string;
  websocket_endpoint: string;
  neural_tts_ready?: boolean;
  supported_languages: VoiceLanguageProfile[];
  neural_voices?: VoiceOption[];
}

export interface HealthStatus {
  status: string;
  service: string;
  tagline?: string;
  environment?: string;
  version: string;
  database_provider?: string;
  database_mode?: string;
  firebase_project_id?: string;
  database_connected: boolean;
  database_error?: string | null;
  gemini_configured: boolean;
  gemini_connected?: boolean;
  gemini_error?: string | null;
  gemini_model: string;
  gemini_live_model?: string;
}

export type SystemActionName =
  | "system_info"
  | "open_app"
  | "open_url"
  | "volume"
  | "media"
  | "list_files"
  | "screenshot"
  | "lock_screen";

export interface SystemExecuteResult {
  status: "executed" | "permission_required" | "confirmation_required" | "blocked";
  action: SystemActionName;
  summary: string;
  spoken_summary: string;
  details: Record<string, unknown>;
  attached_file?: UploadedFile | null;
}

export interface SystemCapabilities {
  os_name: string;
  hostname: string;
  supported_actions: string[];
  allowed_apps: string[];
  allowed_folders: string[];
  requires_permission: boolean;
}
