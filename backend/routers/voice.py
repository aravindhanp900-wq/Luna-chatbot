import asyncio
from typing import Any, Dict

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, WebSocket, status

from database.firebase_db import db_manager
from models.schemas import LanguageCode, TTSRequest, VoiceConfigResponse
from services.gemini_service import gemini_service
from services.voice_service import voice_service
from utils.auth import decode_access_token, get_current_user, serialize_user

router = APIRouter(prefix="/voice", tags=["Voice & Gemini Live"])


@router.get("/config", response_model=VoiceConfigResponse)
def get_voice_configuration(
    current_user: Dict[str, Any] = Depends(get_current_user),
) -> VoiceConfigResponse:
    _ = current_user
    return voice_service.get_voice_config()


@router.post("/tts")
async def synthesize_voice(
    payload: TTSRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
) -> Response:
    _ = current_user
    audio_bytes = await voice_service.synthesize_speech(
        text=payload.text,
        language=payload.language,
        voice_id=payload.voice_id,
        rate=payload.rate,
    )
    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/transcribe")
async def transcribe_voice_audio(
    file: UploadFile = File(...),
    current_user: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, str]:
    """Transcribe English, Tamil, Tanglish, or code-switched microphone audio via Gemini."""
    _ = current_user
    audio_bytes = await file.read()
    if not audio_bytes or len(audio_bytes) < 256:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Audio recording was empty or too short.",
        )
    if len(audio_bytes) > 6 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Audio recording exceeds 6 MB limit.",
        )
    mime_type = (file.content_type or "audio/webm").split(";")[0].strip() or "audio/webm"
    transcript, detected_style = await asyncio.to_thread(
        gemini_service.transcribe_audio, audio_bytes, mime_type
    )
    detected_lang = "ta" if detected_style.startswith("ta_") or detected_style == "mixed_ta_en" else "en"
    return {
        "transcript": transcript,
        "detected_style": detected_style,
        "detected_language": detected_lang,
    }


@router.websocket("/live")
async def gemini_live_websocket(
    websocket: WebSocket,
    token: str = Query(default=""),
    language: LanguageCode = Query(default="en"),
) -> None:
    await websocket.accept()
    if not token:
        await websocket.send_json(
            {"type": "error", "detail": "Missing authentication token."}
        )
        await websocket.close(code=1008)
        return

    try:
        payload = decode_access_token(token)
        db = db_manager.get_db()
        user_doc = db["users"].find_one({"_id": str(payload["sub"])})
        if not user_doc:
            await websocket.send_json({"type": "error", "detail": "User not found."})
            await websocket.close(code=1008)
            return
        user = serialize_user(user_doc)
    except Exception as exc:
        await websocket.send_json(
            {"type": "error", "detail": f"Authentication failed: {exc}"}
        )
        await websocket.close(code=1008)
        return

    await voice_service.handle_gemini_live_websocket(
        websocket=websocket,
        user=user,
        language=language,
    )
