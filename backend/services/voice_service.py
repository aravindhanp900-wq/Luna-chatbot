import asyncio
import base64
import io
import json
import re
import time
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, WebSocket, WebSocketDisconnect, status

try:
    from google import genai
    from google.genai import types
except ImportError:
    genai = None  # type: ignore
    types = None  # type: ignore

try:
    import edge_tts
except ImportError:
    edge_tts = None  # type: ignore

try:
    from gtts import gTTS
except ImportError:
    gTTS = None  # type: ignore

from config import get_settings
from models.schemas import (
    LanguageCode,
    VoiceConfigResponse,
    VoiceLanguageProfile,
    VoiceOption,
)
from services.gemini_service import gemini_service
from services.language_service import (
    clean_text_for_tts,
    prepare_tanglish_for_speech,
    segment_text_for_tts,
)

# Single unified sweet & pleasant female voice across English, Tamil, Tanglish & mixed speech
LUNA_FIXED_VOICE_ID = "en-US-EmmaMultilingualNeural"
LUNA_FIXED_VOICE_NAME = "LUNA Premium Female Voice"
LUNA_FIXED_VOICE_PITCH = "+0Hz"

# Calibrated language-specific speaking rates for natural, unhurried English & fluent Tamil
LUNA_VOICE_RATE_EN = "-7%"
LUNA_VOICE_RATE_TA = "+10%"
LUNA_VOICE_RATE_MIXED = "+3%"

_TAMIL_SCRIPT_RE = re.compile(r"[\u0B80-\u0BFF]")
_ASCII_LETTER_RE = re.compile(r"[A-Za-z]")

NEURAL_VOICES: List[VoiceOption] = [
    VoiceOption(
        id=LUNA_FIXED_VOICE_ID,
        name=LUNA_FIXED_VOICE_NAME,
        language="en",
        locale="en-US",
        gender="Female",
        provider="neural",
    ),
]

DEFAULT_VOICE_BY_LANG: Dict[LanguageCode, str] = {
    "en": LUNA_FIXED_VOICE_ID,
    "ta": LUNA_FIXED_VOICE_ID,
}
ALLOWED_VOICE_IDS = {v.id: v for v in NEURAL_VOICES}


class VoiceService:
    """
    Voice architecture service:
    1. Serves Web Speech API + Neural TTS voice configuration (English & Tamil).
    2. Synthesizes crystal-clear MP3 audio via Microsoft Neural TTS (`edge-tts`) with `gTTS` fallback.
    3. Provides a Gemini Live API bidirectional WebSocket bridge (/api/voice/live)
       using `gemini-3.8-live` over `v1beta` for low-latency full-duplex audio streaming.
    """

    def __init__(self) -> None:
        self._tts_cache: OrderedDict[Tuple[str, str, str], Tuple[float, bytes]] = OrderedDict()
        self._tts_cache_ttl = 600.0
        self._tts_cache_max = 64
        self._config_cache: Optional[Tuple[float, VoiceConfigResponse]] = None

    def get_voice_config(self) -> VoiceConfigResponse:
        now = time.monotonic()
        if self._config_cache and self._config_cache[0] > now:
            return self._config_cache[1]

        settings = get_settings()
        gemini_ok, _ = gemini_service.check_configuration()

        cfg = VoiceConfigResponse(
            mode="web_speech_api",
            gemini_live_ready=gemini_ok,
            gemini_live_model=settings.GEMINI_LIVE_MODEL,
            websocket_endpoint="/api/voice/live",
            neural_tts_ready=bool(edge_tts is not None or gTTS is not None),
            neural_voices=NEURAL_VOICES,
            supported_languages=[
                VoiceLanguageProfile(
                    code="en",
                    bcp47="en-US",
                    label="English",
                    native_label="English",
                    preferred_voice_keywords=[
                        "Microsoft EmmaMultilingual Online (Natural)",
                        "Microsoft AvaMultilingual Online (Natural)",
                        "Microsoft Sonia Online (Natural)",
                        "Samantha",
                        "Google UK English Female",
                        "Microsoft Zira",
                    ],
                ),
                VoiceLanguageProfile(
                    code="ta",
                    bcp47="ta-IN",
                    label="Tamil",
                    native_label="தமிழ்",
                    preferred_voice_keywords=[
                        "Microsoft EmmaMultilingual Online (Natural)",
                        "Microsoft Pallavi Online (Natural)",
                        "Tamil",
                        "ta-IN",
                    ],
                ),
            ],
        )
        self._config_cache = (now + 30.0, cfg)
        return cfg

    def _pick_voice_for_segment(
        self,
        seg_lang: str,
        requested_voice_id: Optional[str] = None,
    ) -> Tuple[str, LanguageCode]:
        """Always route every segment through the single fixed LUNA premium female voice."""
        _ = requested_voice_id
        fallback_lang: LanguageCode = "ta" if seg_lang == "ta" else "en"
        return LUNA_FIXED_VOICE_ID, fallback_lang

    async def _synth_segment(
        self, text: str, voice_name: str, fallback_lang: LanguageCode, rate: str
    ) -> bytes:
        _ = voice_name
        edge_err = "edge-tts not installed"
        if edge_tts is not None:
            for attempt in range(2):
                try:
                    communicate = edge_tts.Communicate(
                        text,
                        LUNA_FIXED_VOICE_ID,
                        rate=rate,
                        pitch=LUNA_FIXED_VOICE_PITCH,
                        volume="+0%",
                    )
                    buf = bytearray()
                    async for chunk in communicate.stream():
                        if chunk.get("type") == "audio":
                            buf.extend(chunk["data"])
                    if len(buf) > 0:
                        return bytes(buf)
                    edge_err = "empty audio stream"
                except Exception as exc:
                    edge_err = str(exc)
                if attempt == 0:
                    await asyncio.sleep(0.2)

        if gTTS is not None:
            try:
                def _synth_gtts() -> bytes:
                    mp3_io = io.BytesIO()
                    tts = gTTS(text=text, lang=fallback_lang, slow=False)
                    tts.write_to_fp(mp3_io)
                    return mp3_io.getvalue()

                data = await asyncio.to_thread(_synth_gtts)
                if data:
                    return data
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Speech synthesis failed: {exc}",
                ) from exc

        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"LUNA Neural TTS unavailable ({edge_err}).",
        )

    @staticmethod
    def _split_sentences(text: str, max_chars: int = 900) -> List[str]:
        """Split cleanly at natural sentence boundaries while keeping numbered prefixes intact."""
        raw_sentences = re.split(r"(?<!\b\d)(?<!\.\d)(?<=[.!?।])\s+", text.strip())
        units: List[str] = []
        for sent in raw_sentences:
            part = sent.strip()
            if not part or not re.search(r"[A-Za-z0-9\u0B80-\u0BFF]", part):
                continue
            if len(part) <= max_chars:
                units.append(part)
                continue
            # Split extra-long single sentences smoothly on clause commas/semicolons
            clauses = re.split(r"(?<=[,;:])\s+", part)
            cur = ""
            for clause in clauses:
                if cur and len(cur) + 1 + len(clause) > max_chars:
                    units.append(cur)
                    cur = clause
                else:
                    cur = f"{cur} {clause}".strip()
            if cur:
                units.append(cur)
        return units or [text.strip()]

    @staticmethod
    def _detect_segment_rate_and_lang(sentence: str) -> Tuple[str, LanguageCode]:
        """Pick language-specific speed automatically: slower crisp EN, fluent smooth TA, balanced MIX."""
        ta_chars = len(_TAMIL_SCRIPT_RE.findall(sentence))
        if ta_chars == 0:
            return LUNA_VOICE_RATE_EN, "en"
        en_chars = len(_ASCII_LETTER_RE.findall(sentence))
        if en_chars <= 3 or ta_chars >= en_chars * 1.5:
            return LUNA_VOICE_RATE_TA, "ta"
        return LUNA_VOICE_RATE_MIXED, "ta"

    def _build_synthesis_plan(
        self,
        spoken_text: str,
        requested_rate: Optional[str] = None,
        max_chars: int = 900,
    ) -> Tuple[str, List[Tuple[str, str, LanguageCode, str]]]:
        """
        Group consecutive sentences sharing the same optimal language rate so pure English,
        pure Tamil, and bilingual responses each get tuned speaking speeds with minimal splicing.
        """
        explicit = (requested_rate or "").strip()
        use_explicit = bool(explicit and explicit.lower() != "auto" and re.match(r"^[+-]\d{1,2}%$", explicit))
        rate_tag = explicit if use_explicit else "auto"

        units = self._split_sentences(spoken_text, max_chars=max_chars)
        plan: List[Tuple[str, str, LanguageCode, str]] = []
        for unit in units:
            seg_rate, fb_lang = (
                (explicit, "ta" if _TAMIL_SCRIPT_RE.search(unit) else "en")
                if use_explicit
                else self._detect_segment_rate_and_lang(unit)
            )
            if (
                plan
                and plan[-1][2] == fb_lang
                and plan[-1][3] == seg_rate
                and len(plan[-1][0]) + 1 + len(unit) <= max_chars
            ):
                prev_txt, v_id, prev_lang, prev_rate = plan[-1]
                plan[-1] = (f"{prev_txt} {unit}", v_id, prev_lang, prev_rate)
            else:
                plan.append((unit, LUNA_FIXED_VOICE_ID, fb_lang, seg_rate))

        return rate_tag, plan

    async def synthesize_speech(
        self,
        text: str,
        language: LanguageCode = "en",
        voice_id: Optional[str] = None,
        rate: str = "auto",
    ) -> bytes:
        """Synthesize natural, smooth MP3 speech with language-tuned pacing and one female voice."""
        _ = (language, voice_id)
        clean = clean_text_for_tts(text)
        if not clean:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No speakable text provided.",
            )

        spoken_text = prepare_tanglish_for_speech(clean)
        rate_tag, resolved = self._build_synthesis_plan(spoken_text, requested_rate=rate)

        cache_key = (f"{LUNA_FIXED_VOICE_ID}:{LUNA_FIXED_VOICE_PITCH}", rate_tag, spoken_text)
        now = time.monotonic()
        cached_tts = self._tts_cache.get(cache_key)
        if cached_tts and cached_tts[0] > now:
            self._tts_cache.move_to_end(cache_key)
            return cached_tts[1]

        if len(resolved) == 1:
            seg_txt, v_name, fb_lang, seg_rate = resolved[0]
            audio_parts = [await self._synth_segment(seg_txt, v_name, fb_lang, seg_rate)]
        else:
            try:
                asyncio.get_running_loop()
                has_loop = True
            except RuntimeError:
                has_loop = False

            if has_loop:
                audio_parts = list(
                    await asyncio.gather(
                        *(
                            self._synth_segment(seg_txt, v_name, fb_lang, seg_rate)
                            for seg_txt, v_name, fb_lang, seg_rate in resolved
                        )
                    )
                )
            else:
                audio_parts = [
                    await self._synth_segment(seg_txt, v_name, fb_lang, seg_rate)
                    for seg_txt, v_name, fb_lang, seg_rate in resolved
                ]
        merged = b"".join(audio_parts)
        if not merged:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Neural TTS generated empty audio.",
            )

        self._tts_cache[cache_key] = (time.monotonic() + self._tts_cache_ttl, merged)
        if len(self._tts_cache) > self._tts_cache_max:
            self._tts_cache.popitem(last=False)
        return merged

    async def handle_gemini_live_websocket(
        self,
        websocket: WebSocket,
        user: Dict[str, Any],
        language: LanguageCode = "en",
    ) -> None:
        ok, err = gemini_service.check_configuration()
        if not ok or genai is None or types is None:
            await websocket.send_json(
                {
                    "type": "error",
                    "detail": err or "Gemini Live unavailable. Falling back to Web Speech API.",
                }
            )
            await websocket.close(code=1011)
            return

        settings = get_settings()
        client = genai.Client(
            api_key=settings.GEMINI_API_KEY.strip(),
            http_options={"api_version": "v1beta"},
        )
        live_config = types.LiveConnectConfig(
            response_modalities=["AUDIO"],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(
                        voice_name="Aoede"
                    )
                )
            ),
            system_instruction=gemini_service.build_system_instruction(
                language=language, user_name=user.get("full_name", "there")
            ),
        )

        try:
            async with client.aio.live.connect(
                model=settings.GEMINI_LIVE_MODEL, config=live_config
            ) as session:
                await websocket.send_json(
                    {
                        "type": "ready",
                        "model": settings.GEMINI_LIVE_MODEL,
                        "language": language,
                    }
                )

                async def client_to_gemini() -> None:
                    while True:
                        raw = await websocket.receive_text()
                        payload = json.loads(raw)
                        msg_type = payload.get("type")
                        if msg_type == "audio":
                            pcm_bytes = base64.b64decode(payload["data"])
                            await session.send_realtime_input(
                                audio=types.Blob(
                                    data=pcm_bytes,
                                    mime_type=payload.get(
                                        "mime_type", "audio/pcm;rate=16000"
                                    ),
                                )
                            )
                        elif msg_type == "text":
                            await session.send_client_content(
                                turns=types.Content(
                                    role="user",
                                    parts=[types.Part.from_text(text=payload["text"])],
                                ),
                                turn_complete=True,
                            )

                async def gemini_to_client() -> None:
                    async for response in session.receive():
                        server_content = getattr(response, "server_content", None)
                        if not server_content:
                            continue
                        model_turn = getattr(server_content, "model_turn", None)
                        if model_turn and getattr(model_turn, "parts", None):
                            for part in model_turn.parts:
                                inline = getattr(part, "inline_data", None)
                                if inline and getattr(inline, "data", None):
                                    await websocket.send_json(
                                        {
                                            "type": "audio",
                                            "data": base64.b64encode(inline.data).decode(
                                                "ascii"
                                            ),
                                            "mime_type": inline.mime_type
                                            or "audio/pcm;rate=24000",
                                        }
                                    )
                                if getattr(part, "text", None):
                                    await websocket.send_json(
                                        {"type": "text", "text": part.text}
                                    )
                        if getattr(server_content, "turn_complete", False):
                            await websocket.send_json({"type": "turn_complete"})

                await asyncio.gather(client_to_gemini(), gemini_to_client())
        except WebSocketDisconnect:
            return
        except Exception as exc:
            try:
                await websocket.send_json(
                    {"type": "error", "detail": f"Gemini Live session error: {exc}"}
                )
            except Exception:
                pass


voice_service = VoiceService()
