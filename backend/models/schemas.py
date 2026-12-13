from datetime import datetime
from typing import Annotated, List, Literal, Optional
from pydantic import BaseModel, Field

try:
    import email_validator  # noqa: F401
    from pydantic import EmailStr
except ImportError:
    EmailStr = Annotated[str, Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]  # type: ignore

LanguageCode = Literal["en", "ta"]


# ---------- Auth & User Schemas ----------

class UserRegisterRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=80)
    email: EmailStr
    password: str = Field(..., min_length=6, max_length=128)
    preferred_language: LanguageCode = "en"


class UserLoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=1, max_length=128)


class GoogleAuthRequest(BaseModel):
    id_token: str = Field(..., min_length=10, max_length=8192)


class UserProfileResponse(BaseModel):
    id: str
    full_name: str
    email: EmailStr
    avatar_url: Optional[str] = None
    auth_provider: Literal["password", "google"] = "password"
    preferred_language: LanguageCode = "en"
    voice_enabled: bool = True
    created_at: datetime


class UserProfileUpdateRequest(BaseModel):
    full_name: Optional[str] = Field(None, min_length=2, max_length=80)
    preferred_language: Optional[LanguageCode] = None
    voice_enabled: Optional[bool] = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserProfileResponse


# ---------- File Upload Schemas ----------

FileCategory = Literal[
    "image",
    "pdf",
    "text",
    "document",
    "spreadsheet",
    "presentation",
    "code",
    "archive",
    "audio",
    "video",
]


class UploadedFileResponse(BaseModel):
    id: str
    filename: str
    content_type: str
    size_bytes: int
    file_category: FileCategory
    processing_status: str = "ready"
    conversation_id: Optional[str] = None
    extracted_preview: Optional[str] = None
    created_at: datetime


# ---------- Chat & Conversation Schemas ----------

class MessageAttachment(BaseModel):
    file_id: str
    filename: str
    content_type: str
    file_category: FileCategory


class ChatMessage(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    content: str
    language: LanguageCode = "en"
    attachments: List[MessageAttachment] = Field(default_factory=list)
    created_at: datetime


class ChatCompletionRequest(BaseModel):
    conversation_id: Optional[str] = None
    message: str = Field(..., min_length=1, max_length=16000)
    language: LanguageCode = "en"
    attachment_ids: List[str] = Field(default_factory=list)
    stream: bool = True
    regenerate: bool = False
    edit_message_id: Optional[str] = None


class ConversationCreateRequest(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=120)
    language: LanguageCode = "en"


class ConversationRenameRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)


class ConversationSummary(BaseModel):
    id: str
    title: str
    language: LanguageCode = "en"
    message_count: int
    last_message_preview: str = ""
    created_at: datetime
    updated_at: datetime


class ConversationDetail(BaseModel):
    id: str
    title: str
    language: LanguageCode = "en"
    messages: List[ChatMessage] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


# ---------- Voice & Gemini Live Architecture Schemas ----------

class VoiceLanguageProfile(BaseModel):
    code: LanguageCode
    bcp47: str
    label: str
    native_label: str
    preferred_voice_keywords: List[str]


class VoiceOption(BaseModel):
    id: str
    name: str
    language: LanguageCode
    locale: str
    gender: str
    provider: Literal["neural", "browser"] = "neural"


class VoiceConfigResponse(BaseModel):
    mode: Literal["web_speech_api", "gemini_live_api"]
    gemini_live_ready: bool
    gemini_live_model: str
    websocket_endpoint: str
    neural_tts_ready: bool = True
    supported_languages: List[VoiceLanguageProfile]
    neural_voices: List[VoiceOption] = Field(default_factory=list)


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    language: LanguageCode = "en"
    voice_id: Optional[str] = None
    rate: str = "auto"


# ---------- Host System Access & Command Schemas ----------

SystemActionName = Literal[
    "system_info",
    "open_app",
    "open_url",
    "volume",
    "media",
    "list_files",
    "screenshot",
    "lock_screen",
]


class SystemExecuteRequest(BaseModel):
    action: SystemActionName
    target: Optional[str] = Field(None, max_length=300)
    permission_granted: bool = False
    confirmed: bool = False
    language: LanguageCode = "en"


class SystemExecuteResponse(BaseModel):
    status: Literal["executed", "permission_required", "confirmation_required", "blocked"]
    action: SystemActionName
    summary: str
    spoken_summary: str
    details: dict = Field(default_factory=dict)
    attached_file: Optional[UploadedFileResponse] = None


class SystemCapabilitiesResponse(BaseModel):
    os_name: str
    hostname: str
    supported_actions: List[str]
    allowed_apps: List[str]
    allowed_folders: List[str]
    requires_permission: bool = True
