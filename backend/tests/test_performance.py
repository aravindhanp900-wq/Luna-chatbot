"""
Automated performance, caching, and concurrency tests for LUNA AI backend.
"""

from __future__ import annotations

import concurrent.futures
import sys
import time
from pathlib import Path
from unittest.mock import patch

from fastapi.security import HTTPAuthorizationCredentials

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from config import get_settings  # noqa: E402
from models.schemas import (  # noqa: E402
    ConversationCreateRequest,
    UserRegisterRequest,
)
from routers.auth import register_user  # noqa: E402
from routers.chat import create_conversation, list_conversations  # noqa: E402
from services.chat_service import chat_service  # noqa: E402
from services.gemini_service import gemini_service  # noqa: E402
from services.voice_service import voice_service  # noqa: E402
from tests.test_api import InMemoryDatabase, run_coro  # noqa: E402
from utils.auth import get_current_user, invalidate_user_cache  # noqa: E402


def test_settings_cache_and_user_auth_cache_speed_and_invalidation() -> None:
    fake_db = InMemoryDatabase()
    reg = register_user(
        UserRegisterRequest(
            full_name="Perf Tester",
            email="perf@starkindustries.com",
            password="StrongPassword!99",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=reg.access_token)

    # First call populates cache; subsequent calls hit memory cache
    t0 = time.perf_counter()
    for _ in range(100):
        s = get_settings()
        assert s.APP_NAME == "LUNA AI"
    assert (time.perf_counter() - t0) < 0.1

    u1 = get_current_user(credentials=creds, db=fake_db)  # type: ignore[arg-type]
    assert u1["email"] == "perf@starkindustries.com"

    # Mutate backing DB and confirm cached response until explicit invalidation
    fake_db["users"].update_one(
        {"_id": reg.user.id}, {"$set": {"full_name": "Updated Name"}}
    )
    u_cached = get_current_user(credentials=creds, db=fake_db)  # type: ignore[arg-type]
    assert u_cached["full_name"] == "Perf Tester"

    invalidate_user_cache(reg.user.id)
    u_fresh = get_current_user(credentials=creds, db=fake_db)  # type: ignore[arg-type]
    assert u_fresh["full_name"] == "Updated Name"


def test_conversation_list_cache_and_tts_cache_and_public_qa_rules() -> None:
    fake_db = InMemoryDatabase()
    reg = register_user(
        UserRegisterRequest(
            full_name="Cache Operator",
            email="cache@starkindustries.com",
            password="StrongPassword!99",
            preferred_language="en",
        ),
        db=fake_db,  # type: ignore[arg-type]
    )
    current_user = get_current_user(
        credentials=HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=reg.access_token
        ),
        db=fake_db,  # type: ignore[arg-type]
    )

    conv = create_conversation(
        ConversationCreateRequest(title="Latency Test", language="en"),
        current_user=current_user,
        db=fake_db,  # type: ignore[arg-type]
    )

    with patch.object(
        fake_db["conversations"], "find", wraps=fake_db["conversations"].find
    ) as spy_find:
        list1 = list_conversations(search=None, current_user=current_user, db=fake_db)  # type: ignore[arg-type]
        list2 = list_conversations(search=None, current_user=current_user, db=fake_db)  # type: ignore[arg-type]
        assert len(list1) == 1 and len(list2) == 1
        assert spy_find.call_count == 1  # Second call served cleanly from TTL cache

        chat_service.invalidate_user_conversations(fake_db, reg.user.id)
        list_conversations(search=None, current_user=current_user, db=fake_db)  # type: ignore[arg-type]
        assert spy_find.call_count == 2

    # Ensure personal or time-sensitive prompts are NEVER cached in public QA cache
    assert gemini_service._is_cacheable_public_query("What is my email?") is False
    assert gemini_service._is_cacheable_public_query("What time is it today?") is False
    assert gemini_service._is_cacheable_public_query("Explain binary search clearly.") is True

    # TTS cache check (second identical synthesis skips network synthesis)
    voice_service._tts_cache.clear()
    with patch("services.voice_service.edge_tts") as mock_edge:
        class _FakeComm:
            async def stream(self):
                yield {"type": "audio", "data": b"MP3_TEST_BYTES"}

        mock_edge.Communicate.return_value = _FakeComm()
        first = run_coro(voice_service.synthesize_speech("Hello Sir", language="en"))
        second = run_coro(voice_service.synthesize_speech("Hello Sir", language="en"))
        assert first == b"MP3_TEST_BYTES"
        assert second == b"MP3_TEST_BYTES"
        assert mock_edge.Communicate.call_count == 1

    # Concurrent get_settings + voice config throughput check
    def _worker(_idx: int) -> str:
        return voice_service.get_voice_config().gemini_live_model

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_worker, range(24)))
    assert len(results) == 24
    _ = conv
