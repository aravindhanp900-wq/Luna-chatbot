import os
import tempfile
import threading
from pathlib import Path
from typing import List, Optional, Tuple

from pydantic import BaseModel

try:
    from dotenv import load_dotenv
except ImportError:
    load_dotenv = None

BASE_DIR = Path(__file__).resolve().parent
ENV_FILE_PATH = BASE_DIR / ".env"


def _load_env_file(env_path: Path) -> None:
    """Load backend/.env using its absolute path without caching stale values."""
    if not env_path.exists():
        return
    if load_dotenv is not None:
        load_dotenv(env_path, override=True)
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ[key.strip()] = value.strip().strip('"').strip("'")


def _resolve_upload_dir(raw_dir: str) -> str:
    """Ensure uploads use a writable temp directory when running on Vercel serverless."""
    cleaned = raw_dir.strip()
    if os.getenv("VERCEL"):
        if not cleaned:
            return str(Path(tempfile.gettempdir()) / "luna_uploads")
        p = Path(cleaned)
        return cleaned if p.is_absolute() else str(Path(tempfile.gettempdir()) / p)
    return cleaned or str(BASE_DIR / "uploads")


class Settings(BaseModel):
    """Application settings loaded dynamically from backend/.env."""

    APP_NAME: str = "LUNA AI"
    APP_TAGLINE: str = "Your Intelligent Personal AI Assistant"
    APP_VERSION: str = "1.0.0"
    ENVIRONMENT: str = "Development"
    HOST: str = "127.0.0.1"
    PORT: int = 8000

    # Google Gemini API (server-side only)
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-4-neon"
    GEMINI_LIVE_MODEL: str = "gemini-3.8-live"
    GEMINI_FALLBACK_MODELS: str = (
        "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemma-4-26b-a4b-it"
    )
    GEMINI_TIMEOUT_MS: int = 15000
    GOOGLE_CLIENT_ID: str = ""

    # Firebase (Cloud Firestore / Storage / Admin)
    FIREBASE_API_KEY: str = ""
    FIREBASE_AUTH_DOMAIN: str = ""
    FIREBASE_PROJECT_ID: str = ""
    FIREBASE_STORAGE_BUCKET: str = ""
    FIREBASE_MESSAGING_SENDER_ID: str = ""
    FIREBASE_APP_ID: str = ""
    FIREBASE_MEASUREMENT_ID: str = ""
    FIREBASE_SERVICE_ACCOUNT_PATH: str = ""
    FIREBASE_SERVICE_ACCOUNT_JSON: str = ""

    # JWT Authentication (default 365 days so signed-in sessions persist across restarts until Sign Out)
    JWT_SECRET_KEY: str = "dev-insecure-change-me-in-production-env"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 525600

    # CORS
    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173"

    # File Uploads (use writable temp directory on Vercel serverless read-only filesystem)
    MAX_UPLOAD_SIZE_MB: int = 25
    UPLOAD_DIR: str = str(
        Path(tempfile.gettempdir()) / "luna_uploads"
        if os.getenv("VERCEL")
        else BASE_DIR / "uploads"
    )

    @classmethod
    def from_env(cls) -> "Settings":
        _load_env_file(ENV_FILE_PATH)
        return cls(
            APP_NAME=os.getenv("APP_NAME", "LUNA AI").strip() or "LUNA AI",
            APP_TAGLINE=os.getenv(
                "APP_TAGLINE", "Your Intelligent Personal AI Assistant"
            ).strip()
            or "Your Intelligent Personal AI Assistant",
            ENVIRONMENT=os.getenv("ENVIRONMENT", "Development").strip() or "Development",
            HOST=os.getenv("HOST", "127.0.0.1").strip() or "127.0.0.1",
            PORT=int(os.getenv("PORT", "8000")),
            GEMINI_API_KEY=os.getenv("GEMINI_API_KEY", "").strip(),
            GEMINI_MODEL=os.getenv("GEMINI_MODEL", "gemini-4-neon").strip()
            or "gemini-4-neon",
            GEMINI_LIVE_MODEL=os.getenv("GEMINI_LIVE_MODEL", "gemini-3.8-live").strip()
            or "gemini-3.8-live",
            GEMINI_FALLBACK_MODELS=os.getenv(
                "GEMINI_FALLBACK_MODELS",
                "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemma-4-26b-a4b-it",
            ),
            GEMINI_TIMEOUT_MS=max(
                10000, int(os.getenv("GEMINI_TIMEOUT_MS", "15000"))
            ),
            GOOGLE_CLIENT_ID=os.getenv("GOOGLE_CLIENT_ID", "").strip(),
            FIREBASE_API_KEY=os.getenv("FIREBASE_API_KEY", "").strip(),
            FIREBASE_AUTH_DOMAIN=os.getenv("FIREBASE_AUTH_DOMAIN", "").strip(),
            FIREBASE_PROJECT_ID=os.getenv("FIREBASE_PROJECT_ID", "").strip(),
            FIREBASE_STORAGE_BUCKET=os.getenv("FIREBASE_STORAGE_BUCKET", "").strip(),
            FIREBASE_MESSAGING_SENDER_ID=os.getenv(
                "FIREBASE_MESSAGING_SENDER_ID", ""
            ).strip(),
            FIREBASE_APP_ID=os.getenv("FIREBASE_APP_ID", "").strip(),
            FIREBASE_MEASUREMENT_ID=os.getenv("FIREBASE_MEASUREMENT_ID", "").strip(),
            FIREBASE_SERVICE_ACCOUNT_PATH=os.getenv(
                "FIREBASE_SERVICE_ACCOUNT_PATH", ""
            ).strip(),
            FIREBASE_SERVICE_ACCOUNT_JSON=os.getenv(
                "FIREBASE_SERVICE_ACCOUNT_JSON", ""
            ).strip(),
            JWT_SECRET_KEY=os.getenv(
                "JWT_SECRET_KEY", "dev-insecure-change-me-in-production-env"
            ),
            JWT_ALGORITHM=os.getenv("JWT_ALGORITHM", "HS256"),
            JWT_ACCESS_TOKEN_EXPIRE_MINUTES=int(
                os.getenv("JWT_ACCESS_TOKEN_EXPIRE_MINUTES", "525600")
            ),
            CORS_ORIGINS=os.getenv(
                "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
            ),
            MAX_UPLOAD_SIZE_MB=int(os.getenv("MAX_UPLOAD_SIZE_MB", "25")),
            UPLOAD_DIR=_resolve_upload_dir(os.getenv("UPLOAD_DIR", "")),
        )

    @property
    def cors_origins_list(self) -> List[str]:
        origins = [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]
        for env_key in ("VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
            host = os.getenv(env_key, "").strip().removeprefix("https://").removeprefix("http://").rstrip("/")
            if host:
                origin = f"https://{host}"
                if origin not in origins:
                    origins.append(origin)
        return origins

    @property
    def gemini_fallback_list(self) -> List[str]:
        return [
            m.strip()
            for m in self.GEMINI_FALLBACK_MODELS.split(",")
            if m.strip() and m.strip() != self.GEMINI_MODEL
        ]

    @property
    def max_upload_bytes(self) -> int:
        return self.MAX_UPLOAD_SIZE_MB * 1024 * 1024


_SETTINGS_LOCK = threading.Lock()
_CACHED_SETTINGS: Optional[Settings] = None
_CACHED_ENV_SIG: Optional[Tuple[int, int]] = None


def get_settings() -> Settings:
    """Return cached Settings, automatically reloading whenever backend/.env changes on disk."""
    global _CACHED_SETTINGS, _CACHED_ENV_SIG
    try:
        st = ENV_FILE_PATH.stat()
        sig: Optional[Tuple[int, int]] = (st.st_mtime_ns, st.st_size)
    except OSError:
        sig = None

    if _CACHED_SETTINGS is not None and _CACHED_ENV_SIG == sig:
        return _CACHED_SETTINGS

    with _SETTINGS_LOCK:
        if _CACHED_SETTINGS is None or _CACHED_ENV_SIG != sig:
            _CACHED_SETTINGS = Settings.from_env()
            _CACHED_ENV_SIG = sig
        return _CACHED_SETTINGS
