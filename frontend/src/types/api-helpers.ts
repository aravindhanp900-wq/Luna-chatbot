import type { LanguageCode } from "@/types/index";

export interface ChatCompletionRequestPayload {
  conversation_id?: string | null;
  message: string;
  language: LanguageCode;
  attachment_ids?: string[];
  stream?: boolean;
  regenerate?: boolean;
  edit_message_id?: string;
}

export type {
  AuthResponse,
  ConversationDetail,
  ConversationSummary,
  HealthStatus,
  LanguageCode,
  UploadedFile,
  UserProfile,
  VoiceConfig,
  SystemActionName,
  SystemCapabilities,
  SystemExecuteResult,
} from "@/types/index";
