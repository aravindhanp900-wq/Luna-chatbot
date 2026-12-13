from datetime import datetime, timezone
from typing import Any, Dict, Tuple

import requests
from fastapi import APIRouter, Depends, HTTPException, status

from config import get_settings
from database.firebase_db import db_manager, get_database
from models.schemas import (
    GoogleAuthRequest,
    TokenResponse,
    UserLoginRequest,
    UserProfileResponse,
    UserProfileUpdateRequest,
    UserRegisterRequest,
)
from utils.auth import (
    create_access_token,
    get_current_user,
    hash_password,
    invalidate_user_cache,
    serialize_user,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.post(
    "/register",
    response_model=TokenResponse,
    status_code=status.HTTP_201_CREATED,
)
def register_user(
    payload: UserRegisterRequest,
    db: Any = Depends(get_database),
) -> TokenResponse:
    full_name = payload.full_name.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Full name must contain at least 2 characters.",
        )

    email_normalized = payload.email.strip().lower()
    password_hash = hash_password(payload.password)

    existing = db["users"].find_one({"email": email_normalized})
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    now = datetime.now(timezone.utc)
    user_doc = {
        "full_name": full_name,
        "email": email_normalized,
        "password_hash": password_hash,
        "auth_provider": "password",
        "preferred_language": payload.preferred_language,
        "voice_enabled": True,
        "created_at": now,
        "updated_at": now,
    }
    result = db["users"].insert_one(user_doc)

    user_doc["_id"] = result.inserted_id
    user_profile = serialize_user(user_doc)
    token = create_access_token(
        subject=user_profile["id"],
        extra_claims={"email": user_profile["email"]},
    )
    return TokenResponse(
        access_token=token,
        user=UserProfileResponse(**user_profile),
    )


@router.post("/login", response_model=TokenResponse)
def login_user(
    payload: UserLoginRequest,
    db: Any = Depends(get_database),
) -> TokenResponse:
    email_normalized = payload.email.strip().lower()
    user_doc = db["users"].find_one({"email": email_normalized})

    if not user_doc or not verify_password(
        payload.password, user_doc.get("password_hash", "")
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    user_profile = serialize_user(user_doc)
    token = create_access_token(
        subject=user_profile["id"],
        extra_claims={"email": user_profile["email"]},
    )
    return TokenResponse(
        access_token=token,
        user=UserProfileResponse(**user_profile),
    )


def _verify_google_or_firebase_id_token(id_token: str) -> Tuple[str, str, str | None, str]:
    """
    Verify an OIDC / Firebase ID token server-side and return
    (verified_email, verified_display_name, avatar_url, subject_id).
    Never guesses display_name from email.
    """
    settings = get_settings()

    # 1. Try Firebase Admin SDK if initialized
    if getattr(db_manager, "_admin_client", None) is not None:
        try:
            from firebase_admin import auth as fb_auth

            decoded = fb_auth.verify_id_token(id_token)
            email = (decoded.get("email") or "").strip().lower()
            name = (decoded.get("name") or "").strip()
            picture = decoded.get("picture")
            sub = str(decoded.get("uid") or "")
            if email and decoded.get("email_verified", True):
                return email, name, picture, sub
        except Exception:
            pass

    # 2. Try Firebase Identity Toolkit accounts:lookup (for Firebase Auth Google popup tokens)
    fb_key = settings.FIREBASE_API_KEY.strip()
    if fb_key:
        try:
            resp = requests.post(
                "https://identitytoolkit.googleapis.com/v1/accounts:lookup",
                params={"key": fb_key},
                json={"idToken": id_token},
                timeout=8,
            )
            if resp.status_code == 200:
                users = resp.json().get("users") or []
                if users:
                    u = users[0]
                    email = (u.get("email") or "").strip().lower()
                    name = (u.get("displayName") or "").strip()
                    picture = u.get("photoUrl")
                    sub = str(u.get("localId") or "")
                    if email and u.get("emailVerified", True):
                        return email, name, picture, sub
        except requests.RequestException:
            pass

    # 3. Try direct Google OIDC tokeninfo endpoint (Google Identity Services)
    try:
        resp = requests.get(
            "https://oauth2.googleapis.com/tokeninfo",
            params={"id_token": id_token},
            timeout=8,
        )
        if resp.status_code == 200:
            data = resp.json()
            expected_aud = settings.GOOGLE_CLIENT_ID.strip()
            if expected_aud and data.get("aud") != expected_aud:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Google token audience mismatch.",
                )
            email = (data.get("email") or "").strip().lower()
            name = (data.get("name") or "").strip()
            picture = data.get("picture")
            sub = str(data.get("sub") or "")
            if email and str(data.get("email_verified", "")).lower() == "true":
                return email, name, picture, sub
    except HTTPException:
        raise
    except requests.RequestException:
        pass

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Unable to verify Google authentication token.",
    )


@router.post("/google", response_model=TokenResponse)
def google_login_user(
    payload: GoogleAuthRequest,
    db: Any = Depends(get_database),
) -> TokenResponse:
    email_normalized, verified_name, avatar_url, google_sub = (
        _verify_google_or_firebase_id_token(payload.id_token)
    )
    now = datetime.now(timezone.utc)
    existing = db["users"].find_one({"email": email_normalized})

    if existing:
        updates: Dict[str, Any] = {
            "auth_provider": "google",
            "google_sub": google_sub,
            "updated_at": now,
        }
        if verified_name:
            updates["full_name"] = verified_name
        if avatar_url:
            updates["avatar_url"] = avatar_url
        user_doc = db["users"].find_one_and_update(
            {"_id": str(existing["_id"])},
            {"$set": updates},
            return_document=True,
        ) or existing
        invalidate_user_cache(str(user_doc["_id"]))
    else:
        user_doc = {
            "full_name": verified_name or "Operator",
            "email": email_normalized,
            "avatar_url": avatar_url,
            "auth_provider": "google",
            "google_sub": google_sub,
            "preferred_language": "en",
            "voice_enabled": True,
            "created_at": now,
            "updated_at": now,
        }
        result = db["users"].insert_one(user_doc)
        user_doc["_id"] = result.inserted_id

    user_profile = serialize_user(user_doc)
    token = create_access_token(
        subject=user_profile["id"],
        extra_claims={"email": user_profile["email"], "provider": "google"},
    )
    return TokenResponse(
        access_token=token,
        user=UserProfileResponse(**user_profile),
    )


@router.get("/me", response_model=UserProfileResponse)
def get_profile(
    current_user: Dict[str, Any] = Depends(get_current_user),
) -> UserProfileResponse:
    return UserProfileResponse(**current_user)


@router.put("/me", response_model=UserProfileResponse)
def update_profile(
    payload: UserProfileUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    db: Any = Depends(get_database),
) -> UserProfileResponse:
    updates: Dict[str, Any] = {"updated_at": datetime.now(timezone.utc)}
    if payload.full_name is not None:
        cleaned_name = payload.full_name.strip()
        if len(cleaned_name) < 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Full name must contain at least 2 characters.",
            )
        updates["full_name"] = cleaned_name
    if payload.preferred_language is not None:
        updates["preferred_language"] = payload.preferred_language
    if payload.voice_enabled is not None:
        updates["voice_enabled"] = payload.voice_enabled

    updated = db["users"].find_one_and_update(
        {"_id": current_user["id"]},
        {"$set": updates},
        return_document=True,
    )

    if not updated:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User profile not found.",
        )
    invalidate_user_cache(current_user["id"])
    return UserProfileResponse(**serialize_user(updated))


@router.post("/logout")
def logout_user(
    current_user: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, str]:
    invalidate_user_cache(current_user["id"])
    return {"message": f"Session terminated for {current_user['email']}."}
