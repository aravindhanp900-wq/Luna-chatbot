"""
Backend API & service integration tests for LUNA AI.
Uses an in-memory Firestore-compatible collection double so tests run deterministically
without external network or socket requirements.
"""

from __future__ import annotations

import copy
import re
import sys
import uuid
from pathlib import Path
from typing import Any, Coroutine, Dict, List, Optional, TypeVar
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

T = TypeVar("T")


def run_coro(coro: Coroutine[Any, Any, T]) -> T:
    """Drive an immediately-resolving coroutine without requiring OS sockets."""
    try:
        coro.send(None)
    except StopIteration as exc:
        return exc.value
    raise RuntimeError("Coroutine yielded unexpectedly in unit test.")


BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from database.firebase_db import (  # noqa: E402
    _from_firestore_value,
    _to_firestore_value,
    db_manager,
)
from main import app, health_check, root  # noqa: E402
from models.schemas import (  # noqa: E402
    ChatCompletionRequest,
    ConversationCreateRequest,
    ConversationRenameRequest,
    GoogleAuthRequest,
    SystemExecuteRequest,
    TTSRequest,
    UserLoginRequest,
    UserRegisterRequest,
)
from routers.auth import (  # noqa: E402
    get_profile,
    google_login_user,
    login_user,
    register_user,
)
from routers.chat import (  # noqa: E402
    chat_completion,
    clear_conversation,
    create_conversation,
    delete_conversation,
    list_conversations,
    rename_conversation,
)
from routers.files import (  # noqa: E402
    delete_file,
    get_file_content,
    get_file_metadata,
    list_conversation_files,
    upload_file,
)
from services.file_service import file_service, select_relevant_excerpt  # noqa: E402
from routers.system_control import (  # noqa: E402
    execute_system_command,
    get_system_capabilities,
)
from routers.voice import get_voice_configuration, synthesize_voice, transcribe_voice_audio  # noqa: E402
from services.language_service import (  # noqa: E402
    analyze_message_language,
    prepare_tanglish_for_speech,
    segment_text_for_tts,
)
from services.voice_service import (  # noqa: E402
    LUNA_FIXED_VOICE_ID,
    clean_text_for_tts,
    voice_service,
)
from services.gemini_service import (  # noqa: E402
    calculate_math,
    detect_language_mode,
    gemini_service,
    get_current_datetime,
    get_luna_system_telemetry,
)
from utils.auth import get_current_user  # noqa: E402


class InMemoryCursor:
    def __init__(self, docs: List[Dict[str, Any]]) -> None:
        self._docs = docs

    def sort(self, key: str, direction: int) -> "InMemoryCursor":
        self._docs.sort(key=lambda d: d.get(key), reverse=(direction < 0))
        return self

    def limit(self, count: int) -> "InMemoryCursor":
        self._docs = self._docs[:count]
        return self

    def __iter__(self):
        return iter(self._docs)


class InMemoryCollection:
    def __init__(self) -> None:
        self._docs: List[Dict[str, Any]] = []

    def create_index(self, *_args, **_kwargs) -> None:
        return None

    @staticmethod
    def _matches(doc: Dict[str, Any], query: Dict[str, Any]) -> bool:
        for key, val in query.items():
            if key == "$or":
                if not any(InMemoryCollection._matches(doc, sub) for sub in val):
                    return False
                continue

            if "." in key:
                parts = key.split(".")
                if (
                    parts == ["messages", "content"]
                    and isinstance(val, dict)
                    and "$regex" in val
                ):
                    pattern = val["$regex"]
                    flags = re.IGNORECASE if "i" in val.get("$options", "") else 0
                    if not any(
                        re.search(pattern, m.get("content", ""), flags)
                        for m in doc.get("messages", [])
                    ):
                        return False
                    continue

            doc_val = doc.get(key)
            if isinstance(val, dict):
                if "$in" in val and doc_val not in val["$in"]:
                    return False
                if "$regex" in val:
                    flags = re.IGNORECASE if "i" in val.get("$options", "") else 0
                    if not re.search(val["$regex"], str(doc_val or ""), flags):
                        return False
            else:
                if doc_val != val:
                    return False
        return True

    def find_one(self, query: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        for doc in self._docs:
            if self._matches(doc, query):
                return copy.deepcopy(doc)
        return None

    def find(self, query: Dict[str, Any]) -> InMemoryCursor:
        matched = [copy.deepcopy(d) for d in self._docs if self._matches(d, query)]
        return InMemoryCursor(matched)

    def insert_one(self, doc: Dict[str, Any]):
        stored = copy.deepcopy(doc)
        stored.setdefault("_id", uuid.uuid4().hex)
        self._docs.append(stored)

        class _Result:
            inserted_id = stored["_id"]

        return _Result()

    def _apply_update(self, doc: Dict[str, Any], update: Dict[str, Any]) -> None:
        if "$set" in update:
            for k, v in update["$set"].items():
                doc[k] = copy.deepcopy(v)
        if "$push" in update:
            for k, v in update["$push"].items():
                arr = doc.setdefault(k, [])
                if isinstance(v, dict) and "$each" in v:
                    arr.extend(copy.deepcopy(v["$each"]))
                else:
                    arr.append(copy.deepcopy(v))

    def update_one(self, query: Dict[str, Any], update: Dict[str, Any]):
        for doc in self._docs:
            if self._matches(doc, query):
                self._apply_update(doc, update)
                return

    def find_one_and_update(
        self, query: Dict[str, Any], update: Dict[str, Any], return_document: bool = True
    ) -> Optional[Dict[str, Any]]:
        _ = return_document
        for doc in self._docs:
            if self._matches(doc, query):
                self._apply_update(doc, update)
                return copy.deepcopy(doc)
        return None

    def delete_one(self, query: Dict[str, Any]):
        for idx, doc in enumerate(self._docs):
            if self._matches(doc, query):
                self._docs.pop(idx)

                class _Res:
                    deleted_count = 1

                return _Res()

        class _EmptyRes:
            deleted_count = 0

        return _EmptyRes()


class InMemoryDatabase:
    def __init__(self) -> None:
        self._cols: Dict[str, InMemoryCollection] = {
            "users": InMemoryCollection(),
            "conversations": InMemoryCollection(),
            "files": InMemoryCollection(),
        }

    def __getitem__(self, name: str) -> InMemoryCollection:
        return self._cols.setdefault(name, InMemoryCollection())


def test_root_and_health_and_openapi() -> None:
    fake_db = InMemoryDatabase()
    db_manager.set_database(fake_db)  # type: ignore[arg-type]
    r = root()
    assert r["status"] == "online"
    assert r["service"] == "LUNA AI"
    assert r["docs"] == "/docs"
    with patch("main.gemini_service.verify_connection", return_value=(True, None)):
        h = health_check()
    assert h["database_connected"] is True
    assert h["database_provider"] == "Firebase Firestore"
    assert h["gemini_connected"] is True
    assert h["service"] == "LUNA AI"
    assert h["status"] in ("online", "degraded")
    schema = app.openapi()
    assert "/api/auth/register" in schema["paths"]
    assert "/api/chat/completions" in schema["paths"]
    assert "/api/files/upload" in schema["paths"]
    assert "/api/voice/config" in schema["paths"]


def test_gemini_tools_and_password_limit() -> None:
    math_res = calculate_math("(125 * 8) / 4")
    assert math_res["result"] == 250.0
    dt_res = get_current_datetime("Asia/Kolkata")
    assert dt_res["timezone"] == "Asia/Kolkata"
    tel = get_luna_system_telemetry()
    assert tel["tool_calling"] is True
    assert "ta" in tel["supported_languages"]

    # Verify Firestore value serialization roundtrip
    sample = {"title": "Mark 85", "count": 3, "active": True, "tags": ["ai", "ta"]}
    roundtrip = _from_firestore_value(_to_firestore_value(sample))
    assert roundtrip == sample

    fake_db = InMemoryDatabase()
    db_manager.set_database(fake_db)  # type: ignore[arg-type]
    with pytest.raises(HTTPException) as pw_exc:
        register_user(
            UserRegisterRequest(
                full_name="Long Pass User",
                email="long@stark.ai",
                password="A" * 80,
                preferred_language="en",
            ),
            db=fake_db,  # type: ignore[arg-type]
        )
    assert pw_exc.value.status_code == 400


def test_auth_chat_files_and_voice_flow() -> None:
    fake_db = InMemoryDatabase()
    db_manager.set_database(fake_db)  # type: ignore[arg-type]

    # 1. Register & duplicate check
    reg_res = register_user(
        UserRegisterRequest(
            full_name="Tony Stark",
            email="tony@starkindustries.com",
            password="ArcReactor123!",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    assert reg_res.access_token
    assert reg_res.user.email == "tony@starkindustries.com"

    with pytest.raises(HTTPException) as dup_exc:
        register_user(
            UserRegisterRequest(
                full_name="Tony Stark",
                email="tony@starkindustries.com",
                password="ArcReactor123!",
                preferred_language="en",
            ),
            db=fake_db,  # type: ignore[arg-type]
        )
    assert dup_exc.value.status_code == 409

    # 2. Login & JWT verification
    login_res = login_user(
        UserLoginRequest(email="tony@starkindustries.com", password="ArcReactor123!"),
        db=fake_db,  # type: ignore[arg-type]
    )
    assert login_res.access_token

    current_user = get_current_user(
        credentials=HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=login_res.access_token
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    profile = get_profile(current_user=current_user)
    assert profile.email == "tony@starkindustries.com"

    with pytest.raises(HTTPException) as unauth_exc:
        get_current_user(credentials=None, db=fake_db)  # type: ignore[arg-type]
    assert unauth_exc.value.status_code == 401

    # 3. File upload & invalid extension rejection
    class InMemoryUploadFile:
        def __init__(self, filename: str, data: bytes, content_type: str) -> None:
            self.filename = filename
            self._data = data
            self.content_type = content_type

        async def read(self) -> bytes:
            return self._data

    txt_upload = InMemoryUploadFile(
        filename="diagnostics.txt",
        data=b"Mark 85 arc reactor nominal.",
        content_type="text/plain",
    )
    uploaded = run_coro(
        upload_file(file=txt_upload, current_user=current_user, db=fake_db)  # type: ignore[arg-type]
    )
    assert uploaded.file_category == "text"
    assert "Mark 85" in (uploaded.extracted_preview or "")

    bad_upload = InMemoryUploadFile(
        filename="malware.exe",
        data=b"MZ...",
        content_type="application/octet-stream",
    )
    with pytest.raises(HTTPException) as bad_file_exc:
        run_coro(
            upload_file(file=bad_upload, current_user=current_user, db=fake_db)  # type: ignore[arg-type]
        )
    assert bad_file_exc.value.status_code == 400

    # 4. Conversations CRUD & Chat completion (mocked Gemini)
    conv = create_conversation(
        ConversationCreateRequest(title="Suit Diagnostics", language="en"),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )
    assert conv.title == "Suit Diagnostics"

    with patch(
        "routers.chat.gemini_service.generate_response",
        return_value="All systems nominal, Sir.",
    ):
        reply = chat_completion(
            ChatCompletionRequest(
                conversation_id=conv.id,
                message="Run diagnostics",
                language="en",
                attachment_ids=[uploaded.id],
                stream=False,
            ),
            current_user=current_user,
            db=fake_db,  # type: ignore[arg-type]
        )
        assert reply["assistant_message"]["content"] == "All systems nominal, Sir."

    found = list_conversations(
        search="nominal", current_user=current_user, db=fake_db  # type: ignore[arg-type]
    )
    assert len(found) == 1

    renamed = rename_conversation(
        conv.id,
        ConversationRenameRequest(title="Mark 85 Telemetry"),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )
    assert renamed.title == "Mark 85 Telemetry"

    cleared = clear_conversation(
        conv.id, current_user=current_user, db=fake_db  # type: ignore[arg-type]
    )
    assert cleared.messages == []

    # 5. Voice config (Single Fixed Premium Female Voice + Neural TTS endpoint)
    vc = get_voice_configuration(current_user=current_user)
    codes = [lang.code for lang in vc.supported_languages]
    assert "en" in codes and "ta" in codes
    assert vc.neural_tts_ready is True
    assert len(vc.neural_voices) == 1
    assert vc.neural_voices[0].id == LUNA_FIXED_VOICE_ID
    assert vc.neural_voices[0].gender == "Female"
    assert vc.neural_voices[0].name == "LUNA Premium Female Voice"

    cleaned = clean_text_for_tts("**Hello** `world` [link](https://example.com)")
    assert "Hello world link" == cleaned
    assert prepare_tanglish_for_speech(cleaned) == "Hello world link"
    tanglish_spoken = prepare_tanglish_for_speech(
        "Vanakkam! Naan LUNA. Ungalukku enna help venum?"
    )
    assert "வணக்கம்" in tanglish_spoken
    assert "LUNA" in tanglish_spoken and "help" in tanglish_spoken
    assert "வேணும்" in tanglish_spoken

    with patch(
        "routers.voice.voice_service.synthesize_speech",
        return_value=b"ID3-fake-mp3-bytes",
    ):
        tts_resp = run_coro(
            synthesize_voice(
                TTSRequest(text="Vanakkam", language="ta", voice_id=LUNA_FIXED_VOICE_ID),
                current_user=current_user,
            )
        )
        assert tts_resp.media_type == "audio/mpeg"
        assert tts_resp.body == b"ID3-fake-mp3-bytes"

    # 6. Host system access permission gating & execution
    caps = get_system_capabilities(current_user=current_user)
    assert caps.requires_permission is True
    assert "calculator" in caps.allowed_apps

    denied = execute_system_command(
        SystemExecuteRequest(action="system_info", permission_granted=False, language="en"),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )
    assert denied.status == "permission_required"

    allowed_info = execute_system_command(
        SystemExecuteRequest(action="system_info", permission_granted=True, language="en"),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )
    assert allowed_info.status == "executed"
    assert allowed_info.details.get("hostname")

    unconfirmed_lock = execute_system_command(
        SystemExecuteRequest(
            action="lock_screen", permission_granted=True, confirmed=False, language="en"
        ),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )
    assert unconfirmed_lock.status == "confirmation_required"

    blocked_app = execute_system_command(
        SystemExecuteRequest(
            action="open_app",
            target="powershell_evil_script",
            permission_granted=True,
            language="en",
        ),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )
    assert blocked_app.status == "blocked"

    # 7. Cleanup
    delete_file(uploaded.id, current_user=current_user, db=fake_db)  # type: ignore[arg-type]
    delete_conversation(conv.id, current_user=current_user, db=fake_db)  # type: ignore[arg-type]


def test_multilingual_detection_and_google_profile_personalization() -> None:
    fake_db = InMemoryDatabase()

    # Multilingual / Tanglish / Mixed script / Edge-case detection checks
    assert detect_language_mode("What is machine learning?", "en") == "en"
    assert (
        detect_language_mode("எனக்கு செயற்கை நுண்ணறிவு பற்றி விளக்கவும்.", "en")
        == "ta_script"
    )
    assert (
        detect_language_mode("Enakku Python programming kathukodunga.", "en")
        == "tanglish"
    )
    assert (
        detect_language_mode("Luna epdi iruka?", "en")
        == "tanglish"
    )
    assert (
        detect_language_mode("Adhoda advantages enna?", "en")
        == "tanglish"
    )
    assert (
        detect_language_mode(
            "Luna, enakku Python programming pathi explain pannu.", "en"
        )
        == "tanglish"
    )
    # UI language 'ta' must NOT force English question into Tamil
    assert detect_language_mode("Explain artificial intelligence.", "ta") == "en"

    # Neutral ultra-short follow-up inherits prior turn context cleanly
    ctx_follow = analyze_message_language(
        "Ok",
        history_messages=[{"role": "user", "content": "Enakku oru doubt irukku."}],
    )
    assert ctx_follow.style == "tanglish"

    # Multi-language TTS segmentation routes English, Tamil, and Tanglish separately
    segs = segment_text_for_tts(
        clean_text_for_tts(
            "Hello Sir. வணக்கம், நான் தயார். Python romba easy ah kathukalam."
        )
    )
    assert [lang for _, lang in segs] == ["en", "ta", "tanglish"]

    # Unified single fixed female voice applies language-specific speeds without switching voices
    voice_service._tts_cache.clear()
    with patch.object(
        voice_service, "_synth_segment", new_callable=AsyncMock, return_value=b"UNIFIED_MP3"
    ) as mock_seg:
        merged_mp3 = run_coro(
            voice_service.synthesize_speech(
                "Hello there. வணக்கம், நான் தயார்.",
                language="en",
                voice_id="ta-IN-PallaviNeural",
            )
        )
        assert merged_mp3 == b"UNIFIED_MP3UNIFIED_MP3"
        assert mock_seg.call_count == 2
        assert mock_seg.call_args_list[0].args[1] == LUNA_FIXED_VOICE_ID
        assert mock_seg.call_args_list[0].args[3] == "-7%"
        assert mock_seg.call_args_list[1].args[1] == LUNA_FIXED_VOICE_ID
        assert mock_seg.call_args_list[1].args[3] == "+10%"

    voice_service._tts_cache.clear()
    with patch.object(
        voice_service, "_synth_segment", new_callable=AsyncMock, return_value=b"MIX_MP3"
    ) as mock_mix:
        run_coro(
            voice_service.synthesize_speech(
                "Python programming பத்தி சுலபமா சொல்றேன்.",
                language="ta",
            )
        )
        assert mock_mix.call_count == 1
        assert mock_mix.call_args_list[0].args[3] == "+3%"
    assert "Tanglish" in gemini_service.build_system_instruction(
        "en", user_name="Aravindhan", detected_mode="tanglish"
    )

    # Google OAuth profile retrieval (verified display name & avatar, never guessed from email)
    with patch(
        "routers.auth._verify_google_or_firebase_id_token",
        return_value=(
            "aravindhan.real@gmail.com",
            "Aravindhan",
            "https://example.com/avatar.png",
            "google-sub-123",
        ),
    ):
        g_res = google_login_user(
            GoogleAuthRequest(id_token="valid-mock-oidc-id-token"),
            db=fake_db,  # type: ignore[arg-type]
        )
        assert g_res.user.email == "aravindhan.real@gmail.com"
        assert g_res.user.full_name == "Aravindhan"
        assert g_res.user.avatar_url == "https://example.com/avatar.png"
        assert g_res.user.auth_provider == "google"

        me = get_current_user(
            credentials=HTTPAuthorizationCredentials(
                scheme="Bearer", credentials=g_res.access_token
            ),
            db=fake_db,  # type: ignore[arg-type]
        )
        assert me["full_name"] == "Aravindhan"


def test_edit_message_and_tts_cleaning() -> None:
    fake_db = InMemoryDatabase()
    db_manager.set_database(fake_db)  # type: ignore[arg-type]

    reg_res = register_user(
        UserRegisterRequest(
            full_name="Aravindhan Test",
            email="edit-test@luna.ai",
            password="Password123!",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    current_user = get_current_user(
        HTTPAuthorizationCredentials(scheme="Bearer", credentials=reg_res.access_token),
        db=fake_db,  # type: ignore[arg-type]
    )

    conv = create_conversation(
        ConversationCreateRequest(title="Edit Branch Test", language="en"),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )

    with patch(
        "routers.chat.gemini_service.generate_response",
        side_effect=["Answer one.", "Answer two.", "Updated answer one."],
    ) as mock_gen:
        r1 = chat_completion(
            ChatCompletionRequest(
                conversation_id=conv.id,
                message="First prompt",
                language="en",
                stream=False,
            ),
            current_user=current_user,
            db=fake_db,  # type: ignore[arg-type]
        )
        r2 = chat_completion(
            ChatCompletionRequest(
                conversation_id=conv.id,
                message="Second prompt",
                language="en",
                stream=False,
            ),
            current_user=current_user,
            db=fake_db,  # type: ignore[arg-type]
        )
        assert len(r2["user_message"]["content"]) > 0
        first_user_id = r1["user_message"]["id"]

        r_edit = chat_completion(
            ChatCompletionRequest(
                conversation_id=conv.id,
                message="Edited first prompt",
                language="en",
                edit_message_id=first_user_id,
                stream=False,
            ),
            current_user=current_user,
            db=fake_db,  # type: ignore[arg-type]
        )
        assert r_edit["user_message"]["id"]
        assert r_edit["user_message"]["content"] == "Edited first prompt"
        assert r_edit["assistant_message"]["content"] == "Updated answer one."

        # History passed on the edit call must have been empty (prior to index 0)
        edit_call_kwargs = mock_gen.call_args_list[-1].kwargs
        assert edit_call_kwargs.get("history_messages") == []

    stored_conv = fake_db["conversations"].find_one({"_id": conv.id})
    assert stored_conv is not None
    assert len(stored_conv["messages"]) == 2
    assert stored_conv["messages"][0]["content"] == "Edited first prompt"
    assert stored_conv["messages"][1]["content"] == "Updated answer one."

    # Verify clean_text_for_tts removes Markdown tables and LaTeX math noise
    sample_md = (
        "### Summary\n"
        "| Topic | Status |\n"
        "| --- | --- |\n"
        "| AI | Fast |\n\n"
        "Formula: $E = mc^2$ and Python-ஆல்."
    )
    cleaned = clean_text_for_tts(sample_md)
    assert "---" not in cleaned
    assert "|" not in cleaned
    assert "$" not in cleaned
    assert "Summary" in cleaned
    assert "E = mc^2" in cleaned
    assert "Python ஆல்" in cleaned


def test_smart_multilingual_asr_and_transcribe_endpoint() -> None:
    from types import SimpleNamespace

    fake_db = InMemoryDatabase()
    reg_res = register_user(
        UserRegisterRequest(
            full_name="ASR Tester",
            email="asr-test@example.com",
            password="Password123!",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    current_user = get_current_user(
        HTTPAuthorizationCredentials(scheme="Bearer", credentials=reg_res.access_token),
        db=fake_db,  # type: ignore[arg-type]
    )

    class _FakeAudioUpload:
        def __init__(self, data: bytes, content_type: str = "audio/webm") -> None:
            self.filename = "mic.webm"
            self._data = data
            self.content_type = content_type

        async def read(self) -> bytes:
            return self._data

    async def _sync_to_thread(fn: Any, *args: Any, **kwargs: Any) -> Any:
        return fn(*args, **kwargs)

    sample_cases = [
        ("Hello Luna, how are you?", "en_conversational", "en"),
        ("லூனா, எப்படி இருக்கிறாய்?", "ta_conversational", "ta"),
        ("Luna, enakku oru help venum.", "tanglish", "en"),
        ("Luna, எனக்கு Python programming பற்றி explain பண்ணு.", "mixed_ta_en", "ta"),
        ("UNCLEAR", "unclear", "en"),
    ]

    for raw_text, expected_style, expected_lang in sample_cases:
        fake_client = SimpleNamespace(
            models=SimpleNamespace(
                generate_content=lambda **_: SimpleNamespace(text=f'"{raw_text}"')
            )
        )
        with (
            patch.object(gemini_service, "_get_client", return_value=fake_client),
            patch("routers.voice.asyncio.to_thread", side_effect=_sync_to_thread),
        ):
            out = run_coro(
                transcribe_voice_audio(
                    file=_FakeAudioUpload(b"RIFF" + b"\x00" * 512),  # type: ignore[arg-type]
                    current_user=current_user,
                )
            )
            assert out["detected_style"] == expected_style
            assert out["detected_language"] == expected_lang
            if raw_text == "UNCLEAR":
                assert out["transcript"] == ""
            else:
                assert out["transcript"] == raw_text


def test_universal_file_uploads_security_chunking_and_multimodal_context() -> None:
    import io
    import wave
    import zipfile
    from docx import Document
    import openpyxl
    from PIL import Image
    from pptx import Presentation

    fake_db = InMemoryDatabase()
    db_manager.set_database(fake_db)  # type: ignore[arg-type]

    reg_owner = register_user(
        UserRegisterRequest(
            full_name="File Owner",
            email="file-owner@example.com",
            password="Password123!",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    owner = get_current_user(
        HTTPAuthorizationCredentials(scheme="Bearer", credentials=reg_owner.access_token),
        db=fake_db,  # type: ignore[arg-type]
    )

    reg_other = register_user(
        UserRegisterRequest(
            full_name="Other User",
            email="other-user@example.com",
            password="Password123!",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    other = get_current_user(
        HTTPAuthorizationCredentials(scheme="Bearer", credentials=reg_other.access_token),
        db=fake_db,  # type: ignore[arg-type]
    )

    class _Upload:
        def __init__(self, filename: str, data: bytes, content_type: str) -> None:
            self.filename = filename
            self._data = data
            self.content_type = content_type

        async def read(self) -> bytes:
            return self._data

    # 1. Word (.docx with heading + table)
    doc = Document()
    doc.add_heading("Project Telemetry", level=1)
    doc.add_paragraph("Core temperature nominal.")
    tbl = doc.add_table(rows=2, cols=2)
    tbl.cell(0, 0).text = "Metric"
    tbl.cell(0, 1).text = "Value"
    tbl.cell(1, 0).text = "Reactor"
    tbl.cell(1, 1).text = "99.4%"
    docx_buf = io.BytesIO()
    doc.save(docx_buf)
    up_docx = run_coro(
        upload_file(
            file=_Upload(  # type: ignore[arg-type]
                "report.docx",
                docx_buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_docx.file_category == "document"
    assert "Project Telemetry" in (up_docx.extracted_preview or "")
    assert "99.4%" in (up_docx.extracted_preview or "")

    # 2. Excel (.xlsx multi-sheet)
    wb = openpyxl.Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Metrics"
    ws.append(["Region", "Revenue"])
    ws.append(["Chennai", 42000])
    xlsx_buf = io.BytesIO()
    wb.save(xlsx_buf)
    up_xlsx = run_coro(
        upload_file(
            file=_Upload(  # type: ignore[arg-type]
                "data.xlsx",
                xlsx_buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_xlsx.file_category == "spreadsheet"
    assert "[Sheet: Metrics]" in (up_xlsx.extracted_preview or "")
    assert "42000" in (up_xlsx.extracted_preview or "")

    # 3. PowerPoint (.pptx with slide text + speaker notes)
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "LUNA Architecture"
    slide.notes_slide.notes_text_frame.text = "Mention Tamil + English AI support."
    pptx_buf = io.BytesIO()
    prs.save(pptx_buf)
    up_pptx = run_coro(
        upload_file(
            file=_Upload(  # type: ignore[arg-type]
                "deck.pptx",
                pptx_buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ),
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_pptx.file_category == "presentation"
    assert "[Slide 1]" in (up_pptx.extracted_preview or "")
    assert "LUNA Architecture" in (up_pptx.extracted_preview or "")

    # 4. Source Code (.py) & RTF
    up_py = run_coro(
        upload_file(
            file=_Upload(  # type: ignore[arg-type]
                "solver.py",
                b"def add(a, b):\n    return a + b\n",
                "text/x-python",
            ),
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_py.file_category == "code"
    assert "def add" in (up_py.extracted_preview or "")

    up_rtf = run_coro(
        upload_file(
            file=_Upload(  # type: ignore[arg-type]
                "notes.rtf",
                rb"{\rtf1\ansi Hello RTF \par Second line}",
                "application/rtf",
            ),
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_rtf.file_category == "document"
    assert "Hello RTF" in (up_rtf.extracted_preview or "")

    # 5. Image (.png) + Audio (.wav) + Video (.mp4 container)
    img_buf = io.BytesIO()
    Image.new("RGB", (32, 24), color=(0, 180, 255)).save(img_buf, format="PNG")
    up_img = run_coro(
        upload_file(
            file=_Upload("diagram.png", img_buf.getvalue(), "image/png"),  # type: ignore[arg-type]
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_img.file_category == "image"
    assert "32x24" in (up_img.extracted_preview or "")

    wav_buf = io.BytesIO()
    with wave.open(wav_buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(b"\x00\x00" * 1600)
    up_wav = run_coro(
        upload_file(
            file=_Upload("clip.wav", wav_buf.getvalue(), "audio/wav"),  # type: ignore[arg-type]
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_wav.file_category == "audio"
    assert up_wav.processing_status == "multimodal_ready"

    mp4_bytes = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + b"\x00" * 64
    up_mp4 = run_coro(
        upload_file(
            file=_Upload("demo.mp4", mp4_bytes, "video/mp4"),  # type: ignore[arg-type]
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_mp4.file_category == "video"
    assert up_mp4.processing_status == "multimodal_ready"

    # 6. Safe ZIP inspection + traversal blocking + disguised executable blocking
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w") as zf:
        zf.writestr("readme.txt", "Archive README body")
    up_zip = run_coro(
        upload_file(
            file=_Upload("bundle.zip", zip_buf.getvalue(), "application/zip"),  # type: ignore[arg-type]
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    )
    assert up_zip.file_category == "archive"
    assert "Archive README body" in (up_zip.extracted_preview or "")

    evil_zip = io.BytesIO()
    with zipfile.ZipFile(evil_zip, "w") as zf:
        zf.writestr("../escape.txt", "bad")
    with pytest.raises(HTTPException) as zip_exc:
        run_coro(
            upload_file(
                file=_Upload("evil.zip", evil_zip.getvalue(), "application/zip"),  # type: ignore[arg-type]
                current_user=owner,
                db=fake_db,  # type: ignore[arg-type]
            )
        )
    assert zip_exc.value.status_code == 400

    with pytest.raises(HTTPException) as exe_exc:
        run_coro(
            upload_file(
                file=_Upload("fake.pdf", b"MZ\x90\x00evil-pe", "application/pdf"),  # type: ignore[arg-type]
                current_user=owner,
                db=fake_db,  # type: ignore[arg-type]
            )
        )
    assert exe_exc.value.status_code == 400

    # 7. Ownership checks (metadata & content)
    meta = get_file_metadata(up_docx.id, current_user=owner, db=fake_db)  # type: ignore[arg-type]
    assert meta.filename == "report.docx"
    raw_resp = get_file_content(up_img.id, current_user=owner, db=fake_db)  # type: ignore[arg-type]
    assert raw_resp.media_type == "image/png"
    with pytest.raises(HTTPException) as other_exc:
        get_file_metadata(up_docx.id, current_user=other, db=fake_db)  # type: ignore[arg-type]
    assert other_exc.value.status_code == 404

    # 8. Multi-file AI context & large-document chunk retrieval
    large_doc = "[Page 1 of 10]\nOverview paragraph.\n\n" + "\n\n".join(
        f"[Page {i} of 10]\n" + ("Filler content. " * 140)
        for i in range(2, 9)
    ) + "\n\n[Page 9 of 10]\nCritical quantum battery threshold is 98.7 Tesla."
    excerpt = select_relevant_excerpt(large_doc, query="quantum battery Tesla threshold", max_chars=4500)
    assert "Overview paragraph" in excerpt
    assert "98.7 Tesla" in excerpt

    attached_docs = file_service.get_user_files_by_ids(
        fake_db, owner["id"], [up_docx.id, up_xlsx.id, up_img.id, up_wav.id]  # type: ignore[arg-type]
    )
    contents = gemini_service._build_contents(
        [], "Analyze all these files together", attachments=attached_docs
    )
    assert len(contents[-1].parts) >= 3  # PNG + WAV + combined text context
    prompt_str = str(contents[-1].parts[-1].text)
    assert "report.docx" in prompt_str and "data.xlsx" in prompt_str and "diagram.png" in prompt_str

    # Link conversation via chat_completion & verify list_conversation_files
    with patch(
        "routers.chat.gemini_service.generate_response",
        return_value="Combined analysis complete.",
    ):
        chat_res = chat_completion(
            ChatCompletionRequest(
                message="Compare these files",
                language="en",
                attachment_ids=[up_docx.id, up_xlsx.id],
                stream=False,
            ),
            current_user=owner,
            db=fake_db,  # type: ignore[arg-type]
        )
    conv_files = list_conversation_files(
        chat_res["conversation_id"], current_user=owner, db=fake_db  # type: ignore[arg-type]
    )
    assert {f.filename for f in conv_files} == {"report.docx", "data.xlsx"}

    # Clean up test files on disk
    for fid in (up_docx.id, up_xlsx.id, up_pptx.id, up_py.id, up_rtf.id, up_img.id, up_wav.id, up_mp4.id, up_zip.id):
        delete_file(fid, current_user=owner, db=fake_db)  # type: ignore[arg-type]
