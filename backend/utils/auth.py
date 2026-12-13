import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

import bcrypt
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from config import get_settings
from database.firebase_db import get_database

bearer_scheme = HTTPBearer(auto_error=False)

# Short-lived in-memory user profile cache keyed by (db_id, user_id) -> (expires_at, serialized_user)
_USER_CACHE_LOCK = threading.Lock()
_USER_CACHE: Dict[Tuple[int, str], Tuple[float, Dict[str, Any]]] = {}
_USER_CACHE_TTL_SECONDS = 45.0


def invalidate_user_cache(user_id: Optional[str] = None) -> None:
    """Evict cached user entries after profile updates or logout."""
    with _USER_CACHE_LOCK:
        if user_id is None:
            _USER_CACHE.clear()
        else:
            stale = [k for k in _USER_CACHE if k[1] == user_id]
            for k in stale:
                _USER_CACHE.pop(k, None)


def hash_password(password: str) -> str:
    """Hash a plain-text password using bcrypt (validates <= 72 UTF-8 bytes)."""
    password_bytes = password.encode("utf-8")
    if len(password_bytes) > 72:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password must not exceed 72 UTF-8 bytes.",
        )
    salt = bcrypt.gensalt(rounds=12)
    hashed = bcrypt.hashpw(password_bytes, salt)
    return hashed.decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a plain-text password against a stored bcrypt hash."""
    try:
        password_bytes = plain_password.encode("utf-8")
        if len(password_bytes) > 72 or not hashed_password:
            return False
        return bcrypt.checkpw(password_bytes, hashed_password.encode("utf-8"))
    except ValueError:
        return False


def create_access_token(
    subject: str,
    extra_claims: Optional[Dict[str, Any]] = None,
    expires_delta: Optional[timedelta] = None,
) -> str:
    """Create a signed JWT access token."""
    settings = get_settings()
    now = datetime.now(timezone.utc)
    expire = now + (
        expires_delta
        if expires_delta is not None
        else timedelta(minutes=settings.JWT_ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    payload: Dict[str, Any] = {
        "sub": subject,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    if extra_claims:
        payload.update(extra_claims)
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> Dict[str, Any]:
    """Decode and validate a JWT access token."""
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
        )
        if not payload.get("sub"):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid authentication token payload.",
            )
        return payload
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please log in again.",
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token.",
        ) from exc


def serialize_user(user_doc: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": str(user_doc["_id"]),
        "full_name": user_doc.get("full_name", "Operator"),
        "email": user_doc["email"],
        "avatar_url": user_doc.get("avatar_url"),
        "auth_provider": user_doc.get("auth_provider", "password"),
        "preferred_language": user_doc.get("preferred_language", "en"),
        "voice_enabled": user_doc.get("voice_enabled", True),
        "created_at": user_doc.get("created_at") or datetime.now(timezone.utc),
    }


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Any = Depends(get_database),
) -> Dict[str, Any]:
    """FastAPI dependency returning the authenticated user document (without password hash)."""
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication credentials were not provided.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    payload = decode_access_token(credentials.credentials)
    user_id = str(payload["sub"]).strip()
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user identifier in token.",
        )

    cache_key = (id(db), user_id)
    now_mono = time.monotonic()
    with _USER_CACHE_LOCK:
        cached = _USER_CACHE.get(cache_key)
        if cached and cached[0] > now_mono:
            return dict(cached[1])

    user_doc = db["users"].find_one({"_id": user_id})
    if not user_doc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found.",
        )
    serialized = serialize_user(user_doc)
    with _USER_CACHE_LOCK:
        if len(_USER_CACHE) > 512:
            _USER_CACHE.clear()
        _USER_CACHE[cache_key] = (now_mono + _USER_CACHE_TTL_SECONDS, dict(serialized))
    return serialized
