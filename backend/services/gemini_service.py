from __future__ import annotations

import ast
import operator
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Generator, List, Optional, Tuple
from zoneinfo import ZoneInfo

import requests
from fastapi import HTTPException, status
from requests.adapters import HTTPAdapter

try:
    from google import genai
    from google.genai import types
except ImportError:
    genai = None  # type: ignore
    types = None  # type: ignore

from config import get_settings
from models.schemas import LanguageCode
from services.file_service import select_relevant_excerpt
from services.language_service import (
    LanguageAnalysis,
    analyze_message_language,
    build_language_directive,
)

_SAFE_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}

_LIVE_SEARCH_PATTERN = re.compile(
    r"\b(current|latest|today|now|recent|news|who is|cm|chief minister|pm|prime minister|"
    r"president|ceo|founder|company|private limited|pvt ltd|limited|stock|price|weather|score|2025|2026)\b",
    re.IGNORECASE,
)


def detect_language_mode(
    text: str,
    ui_language: LanguageCode = "en",
    history_messages: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Delegate language detection to the centralized Language Intelligence Engine."""
    _ = ui_language
    style = analyze_message_language(text, history_messages=history_messages).style
    if style in {"ta_formal", "ta_conversational"}:
        return "ta_script"
    if style == "mixed_ta_en":
        return "mixed_ta_en"
    if style == "tanglish":
        return "tanglish"
    return "en"


def _eval_ast_math(node: ast.AST) -> float:
    if isinstance(node, ast.Expression):
        return _eval_ast_math(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and type(node.op) in _SAFE_OPS:
        return _SAFE_OPS[type(node.op)](_eval_ast_math(node.operand))
    if isinstance(node, ast.BinOp) and type(node.op) in _SAFE_OPS:
        left = _eval_ast_math(node.left)
        right = _eval_ast_math(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 1000:
            raise ValueError("Exponent too large.")
        return _SAFE_OPS[type(node.op)](left, right)
    raise ValueError("Unsupported arithmetic operation.")


_FALLBACK_OFFSETS = {
    "asia/kolkata": ("Asia/Kolkata", timedelta(hours=5, minutes=30)),
    "ist": ("Asia/Kolkata", timedelta(hours=5, minutes=30)),
    "utc": ("UTC", timedelta(0)),
    "gmt": ("GMT", timedelta(0)),
    "america/new_york": ("America/New_York", timedelta(hours=-5)),
    "europe/london": ("Europe/London", timedelta(0)),
}


# ---------- Gemini Tool / Function Calling Tools ----------

def get_current_datetime(timezone_name: str = "Asia/Kolkata") -> Dict[str, str]:
    """Get the current date, time, and weekday for a given IANA timezone (e.g., Asia/Kolkata, UTC)."""
    try:
        tz: Any = ZoneInfo(timezone_name)
    except Exception:
        key = timezone_name.strip().lower()
        if key in _FALLBACK_OFFSETS:
            timezone_name, offset = _FALLBACK_OFFSETS[key]
            tz = timezone(offset)
        else:
            tz = timezone.utc
            timezone_name = "UTC"
    now = datetime.now(tz)
    return {
        "timezone": timezone_name,
        "iso": now.isoformat(),
        "date": now.strftime("%Y-%m-%d"),
        "time": now.strftime("%I:%M:%S %p"),
        "weekday": now.strftime("%A"),
    }


def calculate_math(expression: str) -> Dict[str, Any]:
    """Safely evaluate a mathematical arithmetic expression such as '(125 * 8) / 4'."""
    try:
        tree = ast.parse(expression.strip(), mode="eval")
        result = _eval_ast_math(tree)
        return {"expression": expression, "result": result}
    except Exception as exc:
        return {"expression": expression, "error": str(exc)}


def get_luna_system_telemetry() -> Dict[str, Any]:
    """Return LUNA AI system configuration and supported capabilities."""
    settings = get_settings()
    return {
        "service": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "primary_model": settings.GEMINI_MODEL,
        "live_voice_model": settings.GEMINI_LIVE_MODEL,
        "supported_languages": ["en", "ta"],
        "multimodal": True,
        "tool_calling": True,
        "live_web_search": True,
    }


def search_live_knowledge(query: str) -> Dict[str, Any]:
    """Fetch real-time, up-to-date facts from Wikipedia API first, then Google Search grounding."""
    cleaned_query = (query or "").strip()
    if not cleaned_query:
        return {"error": "Empty search query."}

    # 1. Fast primary (<1s): Wikipedia MediaWiki + REST summary API
    try:
        w = requests.get(
            "https://en.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "list": "search",
                "srsearch": cleaned_query,
                "format": "json",
                "srlimit": 3,
            },
            headers={"User-Agent": "LunaAI/1.0"},
            timeout=4,
        )
        if w.status_code == 200:
            items = w.json().get("query", {}).get("search", [])
            if items:
                top_title = items[0].get("title", "")
                extract = ""
                if top_title:
                    s_resp = requests.get(
                        f"https://en.wikipedia.org/api/rest_v1/page/summary/{requests.utils.quote(top_title)}",
                        headers={"User-Agent": "LunaAI/1.0"},
                        timeout=4,
                    )
                    if s_resp.status_code == 200:
                        extract = (s_resp.json().get("extract") or "").strip()
                summaries = [
                    f"{it.get('title')}: {re.sub(r'<[^>]+>', '', it.get('snippet', ''))}"
                    for it in items
                ]
                return {
                    "source": "wikipedia",
                    "query": cleaned_query,
                    "top_summary": extract,
                    "results": summaries,
                }
    except Exception:
        pass

    # 2. Secondary: Google Search Grounding via gemma-4-26b-a4b-it
    settings = get_settings()
    api_key = settings.GEMINI_API_KEY.strip()
    if genai is not None and types is not None and api_key:
        try:
            search_client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(
                    timeout=18000,
                    retry_options=types.HttpRetryOptions(attempts=1),
                ),
            )
            resp = search_client.models.generate_content(
                model="gemma-4-26b-a4b-it",
                contents=(
                    f"Use Google Search to give accurate, verified, up-to-date real-world facts "
                    f"for this query. Be concise and factual. If no verified information exists, "
                    f"state that clearly:\n{cleaned_query}"
                ),
                config=types.GenerateContentConfig(
                    tools=[types.Tool(google_search=types.GoogleSearch())],
                    temperature=0.2,
                ),
            )
            answer = (getattr(resp, "text", None) or "").strip()
            if answer:
                return {
                    "source": "google_search_grounding",
                    "query": cleaned_query,
                    "answer": answer,
                }
        except Exception:
            pass

    return {
        "source": "none",
        "query": cleaned_query,
        "message": "No live search results found.",
    }


LUNA_TOOLS: List[Callable[..., Any]] = [
    get_current_datetime,
    calculate_math,
    get_luna_system_telemetry,
    search_live_knowledge,
]
_TOOL_MAP: Dict[str, Callable[..., Any]] = {fn.__name__: fn for fn in LUNA_TOOLS}


def _extract_chunk_parts(chunk: Any) -> Tuple[str, List[Any]]:
    """Safely extract text and function_calls from a streamed chunk without SDK warnings."""
    texts: List[str] = []
    fcs: List[Any] = []
    candidates = getattr(chunk, "candidates", None) or []
    for cand in candidates:
        content = getattr(cand, "content", None)
        parts = getattr(content, "parts", None) or []
        for part in parts:
            if getattr(part, "thought", False):
                continue
            t = getattr(part, "text", None)
            if t:
                texts.append(t)
            fc = getattr(part, "function_call", None)
            if fc:
                fcs.append(fc)
    return "".join(texts), fcs


class GeminiService:
    """Server-side Google Gen AI SDK (`google-genai`) integration for LUNA AI."""

    def __init__(self) -> None:
        self._model_cooldowns: Dict[str, float] = {}
        self._last_verify_time: float = 0.0
        self._last_verify_result: Tuple[bool, Optional[str]] = (False, None)
        self._cached_client: Any = None
        self._cached_client_sig: Optional[Tuple[str, int, int]] = None
        self._wiki_session = requests.Session()
        wiki_adapter = HTTPAdapter(pool_connections=16, pool_maxsize=16)
        self._wiki_session.mount("https://", wiki_adapter)
        self._cache_lock = threading.Lock()
        self._wiki_cache: OrderedDict[str, Tuple[float, str]] = OrderedDict()
        self._qa_cache: OrderedDict[Tuple[str, str], Tuple[float, str]] = OrderedDict()

    @staticmethod
    def check_configuration() -> Tuple[bool, Optional[str]]:
        if genai is None or types is None:
            return False, "google-genai package is not installed."
        settings = get_settings()
        api_key = settings.GEMINI_API_KEY.strip()
        if not api_key or "your_google_gemini_api_key" in api_key:
            return False, "GEMINI_API_KEY is not configured in backend/.env."
        return True, None

    def verify_connection(self, force: bool = False) -> Tuple[bool, Optional[str]]:
        """Verify live Gemini Developer API authentication without consuming generation quota."""
        ok, err = self.check_configuration()
        if not ok:
            return False, err

        now = time.monotonic()
        if not force and (now - self._last_verify_time) < 60.0:
            return self._last_verify_result

        settings = get_settings()
        try:
            client = genai.Client(
                api_key=settings.GEMINI_API_KEY.strip(),
                http_options=types.HttpOptions(
                    timeout=10000,
                    retry_options=types.HttpRetryOptions(attempts=1),
                ),
            )
            first_model = next(iter(client.models.list()), None)
            if first_model is None:
                res: Tuple[bool, Optional[str]] = (False, "No Gemini models returned by API.")
            else:
                res = (True, None)
        except Exception as exc:
            msg = str(exc)
            if "API_KEY_INVALID" in msg or "401" in msg or "403" in msg:
                res = (False, "Gemini API key is invalid or unauthorized.")
            else:
                res = (False, f"Gemini API connectivity error: {msg[:180]}")

        self._last_verify_time = now
        self._last_verify_result = res
        return res

    def _get_client(self):
        ok, err = self.check_configuration()
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=err,
            )
        settings = get_settings()
        api_key = settings.GEMINI_API_KEY.strip()
        retry_attempts = 1 if len(settings.gemini_fallback_list) > 0 else 2
        sig = (api_key, settings.GEMINI_TIMEOUT_MS, retry_attempts)
        if self._cached_client is None or self._cached_client_sig != sig:
            self._cached_client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(
                    timeout=settings.GEMINI_TIMEOUT_MS,
                    retry_options=types.HttpRetryOptions(attempts=retry_attempts),
                ),
            )
            self._cached_client_sig = sig
        return self._cached_client

    def warm_up(self) -> None:
        """Pre-warm the HTTP connection pool and check primary model availability at startup."""
        try:
            ok, _ = self.check_configuration()
            if not ok:
                return
            client = self._get_client()
            primary = get_settings().GEMINI_MODEL
            try:
                client.models.generate_content(
                    model=primary,
                    contents="ping",
                    config=types.GenerateContentConfig(max_output_tokens=2),
                )
            except Exception as exc:
                self._mark_cooldown(primary, exc)
        except Exception:
            pass

    @staticmethod
    def build_system_instruction(
        language: LanguageCode,
        user_name: str = "Sir",
        detected_mode: Optional[str] = None,
        analysis: Optional[LanguageAnalysis] = None,
    ) -> str:
        ist_now = get_current_datetime("Asia/Kolkata")
        if analysis is not None:
            lang_directive = build_language_directive(analysis)
        elif detected_mode == "tanglish":
            lang_directive = build_language_directive(
                LanguageAnalysis("tanglish", "en", "explicit", "override")
            )
        elif detected_mode == "mixed_ta_en":
            lang_directive = build_language_directive(
                LanguageAnalysis("mixed_ta_en", "ta", "explicit", "override")
            )
        elif detected_mode == "ta_script" or (detected_mode is None and language == "ta"):
            lang_directive = build_language_directive(
                LanguageAnalysis("ta_conversational", "ta", "explicit", "override")
            )
        else:
            lang_directive = build_language_directive(
                LanguageAnalysis("en_conversational", "en", "explicit", "override")
            )

        return (
            f"You are LUNA, an advanced, warm, futuristic personal AI assistant "
            f"designed to assist {user_name}. Always introduce and refer to yourself as LUNA when asked your name. "
            f"Current Date/Time (IST): {ist_now['weekday']}, {ist_now['date']} {ist_now['time']}. "
            "Always maintain full conversation context across turns, including follow-up pronouns like 'it', 'its', 'that', 'indha', 'athu', or 'adhoda', even when the user switches naturally between English, Tamil, and Tanglish. "
            "Be analytical, accurate, polite, and strictly truthful — prioritize correctness, clarity, and usefulness over filler. "
            "Calibrate response length and structure to match the question: "
            "(1) Simple questions or greetings -> concise, direct 1-3 sentence reply with NO unnecessary headings or fluff; "
            "(2) Technical/conceptual questions -> well-structured paragraphs, clear `###` headings when multi-part, organized bullet/numbered steps, Markdown comparison tables where helpful, clean fenced code blocks tagged with the language, and proper LaTeX math (`$...$` inline or `$$...$$` display) for equations; "
            "(3) Never repeat points, never leave broken/unclosed Markdown, and avoid excessive blank lines. "
            "NEVER invent or guess real-world facts, current officeholders, or company details you cannot verify. "
            "If live reference context is provided in the prompt, use those verified facts; if no verified public information exists for a private entity or niche query, state that honestly and clearly. "
            "When one or more files (PDFs, Word, Excel sheets, PowerPoint slides, images, source code, ZIP archives, audio, or video) are attached: "
            "base your answer strictly on the actual file content and attached media, preserve page/sheet/slide references where present, "
            "analyze multiple files together when several are attached, and NEVER fabricate data not found in the files. "
            "If the user's input is genuinely ambiguous or unclear, politely ask for brief clarification instead of guessing. "
            f"{lang_directive}"
        )

    @staticmethod
    def _build_contents(
        history_messages: List[Dict[str, Any]],
        current_prompt: str,
        attachments: Optional[List[Dict[str, Any]]] = None,
    ) -> List[types.Content]:
        # Prune oldest turns beyond 20 turns or 14,000 chars so TTFT stays low on long threads
        selected_history: List[Dict[str, Any]] = []
        char_budget = 14000
        for msg in reversed(history_messages[-20:]):
            text = msg.get("content", "").strip()
            if not text:
                continue
            cost = len(text)
            if selected_history and (char_budget - cost) < 0:
                break
            char_budget -= cost
            selected_history.append(msg)
        selected_history.reverse()

        contents: List[types.Content] = []
        for msg in selected_history:
            role = "model" if msg["role"] == "assistant" else "user"
            text = msg.get("content", "").strip()
            contents.append(
                types.Content(
                    role=role,
                    parts=[types.Part.from_text(text=text)],
                )
            )

        current_parts: List[types.Part] = []
        document_context_blocks: List[str] = []
        total_attachments = len(attachments or [])
        per_file_budget = max(4500, 22000 // max(1, total_attachments))
        max_inline_media_bytes = 18 * 1024 * 1024

        for idx, file_doc in enumerate(attachments or [], start=1):
            category = file_doc.get("file_category", "document")
            filename = file_doc.get("filename", "attachment")
            proc_status = file_doc.get("processing_status", "ready")
            stored_path = file_doc.get("stored_path")
            mime = file_doc.get("content_type") or "application/octet-stream"
            extracted = (file_doc.get("extracted_text") or "").strip()

            send_binary_to_gemini = category in ("image", "audio", "video") or (
                category == "pdf" and proc_status == "ocr_ready"
            )
            if send_binary_to_gemini and stored_path and Path(stored_path).exists():
                file_path = Path(stored_path)
                file_size = file_path.stat().st_size
                if file_size <= max_inline_media_bytes:
                    raw_bytes = file_path.read_bytes()
                    current_parts.append(
                        types.Part.from_bytes(data=raw_bytes, mime_type=mime)
                    )
                    header = f"--- Attached File {idx}/{total_attachments}: {filename} ({category}, {mime}) ---"
                    if extracted:
                        document_context_blocks.append(
                            f"{header}\n{select_relevant_excerpt(extracted, current_prompt, max_chars=per_file_budget)}\n--- End of {filename} ---"
                        )
                    else:
                        document_context_blocks.append(
                            f"{header}\n[Native {category} binary attached for multimodal understanding.]\n--- End of {filename} ---"
                        )
                    continue

            if extracted:
                excerpt = select_relevant_excerpt(
                    extracted, current_prompt, max_chars=per_file_budget
                )
                document_context_blocks.append(
                    f"--- Attached File {idx}/{total_attachments}: {filename} ({category}) ---\n"
                    f"{excerpt}\n--- End of {filename} ---"
                )
            else:
                document_context_blocks.append(
                    f"--- Attached File {idx}/{total_attachments}: {filename} ({category}) ---\n"
                    f"[No readable text could be extracted from '{filename}'.]\n--- End of {filename} ---"
                )

        full_user_text = current_prompt
        if document_context_blocks:
            joined_docs = "\n\n".join(document_context_blocks)
            full_user_text = f"{joined_docs}\n\nUser Request:\n{current_prompt}"

        current_parts.append(types.Part.from_text(text=full_user_text))
        contents.append(types.Content(role="user", parts=current_parts))
        return contents

    def _candidate_models(self, user_message: str = "", has_attachments: bool = False) -> List[str]:
        _ = (user_message, has_attachments)
        settings = get_settings()
        ordered = [settings.GEMINI_MODEL] + settings.gemini_fallback_list

        deduped: List[str] = []
        for m in ordered:
            if m and m not in deduped:
                deduped.append(m)

        now = time.monotonic()
        active = [m for m in deduped if self._model_cooldowns.get(m, 0.0) <= now]
        return active or deduped

    def _mark_cooldown(self, model_name: str, exc: Exception) -> None:
        msg = str(exc).upper()
        if "LIMIT: 0" in msg or "404" in msg or "NOT_FOUND" in msg:
            self._model_cooldowns[model_name] = time.monotonic() + 3600.0
        elif (
            "503" in msg
            or "UNAVAILABLE" in msg
            or "TIMED OUT" in msg
            or "TIMEOUT" in type(exc).__name__.upper()
            or "DEADLINE_EXCEEDED" in msg
        ):
            self._model_cooldowns[model_name] = time.monotonic() + 90.0

    @staticmethod
    def _is_retryable_model_error(exc: Exception) -> bool:
        code = getattr(exc, "code", None)
        if code in (404, 429, 500, 502, 503, 504):
            return True
        msg = str(exc).upper()
        return any(
            marker in msg
            for marker in (
                "RESOURCE_EXHAUSTED",
                "NOT_FOUND",
                "UNAVAILABLE",
                "DEADLINE_EXCEEDED",
                "TIMEOUT",
                "TIMED OUT",
                "429",
                "404",
                "503",
                "504",
            )
        )

    @staticmethod
    def _to_http_exception(exc: Exception) -> HTTPException:
        code = getattr(exc, "code", None)
        msg = str(exc)
        upper_msg = msg.upper()
        if (
            code == 504
            or "DEADLINE_EXCEEDED" in upper_msg
            or "TIMED OUT" in upper_msg
            or "TIMEOUT" in type(exc).__name__.upper()
        ):
            return HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail="Gemini API request timed out. Please retry.",
            )
        if code in (401, 403) or "API_KEY_INVALID" in msg or "PERMISSION_DENIED" in msg:
            return HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Gemini API authentication failed. Verify GEMINI_API_KEY in backend/.env.",
            )
        if code == 429 or "RESOURCE_EXHAUSTED" in msg:
            return HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Gemini API quota exceeded for the configured models. Try again shortly or check billing/quota.",
            )
        if code == 503 or "UNAVAILABLE" in msg:
            return HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Gemini API is temporarily overloaded. Please retry in a moment.",
            )
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gemini API error: {msg[:240]}",
        )

    def _build_config(
        self,
        model_name: str,
        language: LanguageCode,
        user_name: str,
        allow_tools: bool = True,
        detected_mode: Optional[str] = None,
        analysis: Optional[LanguageAnalysis] = None,
    ) -> types.GenerateContentConfig:
        kwargs: Dict[str, Any] = {
            "system_instruction": self.build_system_instruction(
                language, user_name, detected_mode=detected_mode, analysis=analysis
            ),
            "temperature": 0.4,
        }
        if allow_tools:
            if model_name.startswith("gemma-"):
                kwargs["tools"] = [types.Tool(google_search=types.GoogleSearch())]
            else:
                kwargs["tools"] = LUNA_TOOLS
        return types.GenerateContentConfig(**kwargs)

    @staticmethod
    def _execute_function_calls(function_calls: List[Any]) -> List[types.Part]:
        response_parts: List[types.Part] = []
        for fc in function_calls:
            fn_name = getattr(fc, "name", "") or ""
            fn_args = getattr(fc, "args", None) or {}
            fn = _TOOL_MAP.get(fn_name)
            if fn is None:
                output: Dict[str, Any] = {"error": f"Unknown tool '{fn_name}'."}
            else:
                try:
                    raw = fn(**fn_args)
                    output = raw if isinstance(raw, dict) else {"result": raw}
                except Exception as exc:
                    output = {"error": str(exc)}
            response_parts.append(
                types.Part.from_function_response(name=fn_name, response=output)
            )
        return response_parts

    def _fast_wiki_context(self, query: str) -> str:
        """Cached <=1.1s Wikipedia lookup for real-world factual context without blocking SSE."""
        norm_key = " ".join((query or "").strip().lower().split())[:160]
        if not norm_key:
            return ""

        now = time.monotonic()
        with self._cache_lock:
            hit = self._wiki_cache.get(norm_key)
            if hit and hit[0] > now:
                self._wiki_cache.move_to_end(norm_key)
                return hit[1]

        ctx_result = ""
        try:
            w = self._wiki_session.get(
                "https://en.wikipedia.org/w/api.php",
                params={
                    "action": "query",
                    "list": "search",
                    "srsearch": query.strip()[:160],
                    "format": "json",
                    "srlimit": 2,
                },
                headers={"User-Agent": "LunaAI/1.0"},
                timeout=1.1,
            )
            if w.status_code == 200:
                items = w.json().get("query", {}).get("search", [])
                if items:
                    top_title = items[0].get("title", "")
                    extract = ""
                    if top_title:
                        s_resp = self._wiki_session.get(
                            f"https://en.wikipedia.org/api/rest_v1/page/summary/{requests.utils.quote(top_title)}",
                            headers={"User-Agent": "LunaAI/1.0"},
                            timeout=1.1,
                        )
                        if s_resp.status_code == 200:
                            extract = (s_resp.json().get("extract") or "").strip()
                    snippets = [
                        f"- {it.get('title')}: {re.sub(r'<[^>]+>', '', it.get('snippet', ''))}"
                        for it in items
                    ]
                    ctx = "\n".join(snippets)
                    if extract:
                        ctx = f"Top Wikipedia Summary ({top_title}): {extract[:800]}\n{ctx}"
                    ctx_result = f"[Live Reference Context]\n{ctx}\n[End Reference Context]"
        except Exception:
            ctx_result = ""

        with self._cache_lock:
            self._wiki_cache[norm_key] = (now + 300.0, ctx_result)
            if len(self._wiki_cache) > 128:
                self._wiki_cache.popitem(last=False)
        return ctx_result

    @staticmethod
    def _is_cacheable_public_query(prompt: str) -> bool:
        """Only cache short standalone factual/static prompts without personal or time-sensitive terms."""
        cleaned = (prompt or "").strip()
        if not cleaned or len(cleaned) > 220:
            return False
        if _LIVE_SEARCH_PATTERN.search(cleaned):
            return False
        if re.search(
            r"\b(my|mine|me|i|i'm|i've|we|our|email|file|upload|screenshot|time|date|day)\b",
            cleaned,
            re.IGNORECASE,
        ):
            return False
        return True

    def generate_stream(
        self,
        history_messages: List[Dict[str, Any]],
        user_message: str,
        language: LanguageCode = "en",
        user_name: str = "Sir",
        attachments: Optional[List[Dict[str, Any]]] = None,
    ) -> Generator[str, None, None]:
        analysis = analyze_message_language(user_message, history_messages=history_messages)
        can_cache = (
            not history_messages
            and not attachments
            and self._is_cacheable_public_query(user_message)
        )
        qa_key = (analysis.style, " ".join(user_message.strip().lower().split()))
        if can_cache:
            now = time.monotonic()
            with self._cache_lock:
                cached = self._qa_cache.get(qa_key)
                if cached and cached[0] > now:
                    self._qa_cache.move_to_end(qa_key)
                    text = cached[1]
                    for i in range(0, len(text), 64):
                        yield text[i : i + 64]
                    return

        client = self._get_client()
        enriched_prompt = user_message
        if not attachments and _LIVE_SEARCH_PATTERN.search(user_message or ""):
            wiki_ctx = self._fast_wiki_context(user_message)
            if wiki_ctx:
                enriched_prompt = f"{wiki_ctx}\n\nUser Question: {user_message}"

        contents = self._build_contents(history_messages, enriched_prompt, attachments)
        last_exc: Optional[Exception] = None
        has_attachments = bool(attachments)

        for model_name in self._candidate_models(user_message, has_attachments):
            yielded_any = False
            collected_for_cache: List[str] = []
            config = self._build_config(
                model_name,
                language,
                user_name,
                allow_tools=False,
                analysis=analysis,
            )
            try:
                stream = client.models.generate_content_stream(
                    model=model_name,
                    contents=contents,
                    config=config,
                )
                for chunk in stream:
                    txt, _ = _extract_chunk_parts(chunk)
                    if txt:
                        yielded_any = True
                        if can_cache:
                            collected_for_cache.append(txt)
                        yield txt
                if can_cache and collected_for_cache:
                    full_cached = "".join(collected_for_cache).strip()
                    if full_cached:
                        with self._cache_lock:
                            self._qa_cache[qa_key] = (time.monotonic() + 120.0, full_cached)
                            if len(self._qa_cache) > 64:
                                self._qa_cache.popitem(last=False)
                return
            except Exception as exc:
                last_exc = exc
                self._mark_cooldown(model_name, exc)
                if not yielded_any and self._is_retryable_model_error(exc):
                    continue
                raise self._to_http_exception(exc) from exc

        if last_exc is not None:
            raise self._to_http_exception(last_exc) from last_exc

    def generate_response(
        self,
        history_messages: List[Dict[str, Any]],
        user_message: str,
        language: LanguageCode = "en",
        user_name: str = "Sir",
        attachments: Optional[List[Dict[str, Any]]] = None,
    ) -> str:
        client = self._get_client()
        contents = self._build_contents(history_messages, user_message, attachments)
        history = contents[:-1]
        current_parts = contents[-1].parts or [types.Part.from_text(text=user_message)]
        last_exc: Optional[Exception] = None
        has_attachments = bool(attachments)

        analysis = analyze_message_language(user_message, history_messages=history_messages)
        for model_name in self._candidate_models(user_message, has_attachments):
            config = self._build_config(
                model_name,
                language,
                user_name,
                allow_tools=True,
                analysis=analysis,
            )
            try:
                chat = client.chats.create(
                    model=model_name,
                    config=config,
                    history=history,
                )
                response = chat.send_message(current_parts)
                return (getattr(response, "text", None) or "").strip()
            except Exception as exc:
                last_exc = exc
                self._mark_cooldown(model_name, exc)
                if self._is_retryable_model_error(exc):
                    continue
                raise self._to_http_exception(exc) from exc

        if last_exc is not None:
            raise self._to_http_exception(last_exc) from last_exc
        return ""

    def suggest_title(self, first_message: str, language: LanguageCode = "en") -> str:
        """Create a short, clean conversation title immediately without extra API latency."""
        _ = language
        clean = " ".join(first_message.strip().split())
        if not clean:
            return "New LUNA Session"
        words = clean.split()
        short = " ".join(words[:6])
        if len(short) > 48:
            short = short[:45].rstrip() + "..."
        elif len(words) > 6:
            short += "..."
        return short

    def transcribe_audio(
        self, audio_bytes: bytes, mime_type: str = "audio/webm"
    ) -> Tuple[str, str]:
        """
        Single unified multilingual ASR engine for English, Tamil, Tanglish,
        and code-switched Tamil-English speech without translation.
        """
        client = self._get_client()
        prompt = (
            "Listen carefully to this audio and transcribe the user's exact spoken words cleanly.\n"
            "Rules:\n"
            "1. If spoken in English, output accurate English with normal punctuation.\n"
            "2. If spoken purely in Tamil, output natural Tamil Unicode script (do not translate to English).\n"
            "3. If spoken in Tanglish or mixed Tamil+English (e.g., 'Luna, enakku Python programming pathi explain pannu' "
            "or mixed Tamil words + English technical terms), preserve ALL technical English terms accurately in English "
            "and write the Tamil words clearly in Tamil script or natural Tanglish matching the utterance.\n"
            "4. Preserve exact word order and proper nouns like LUNA, Python, Gmail, YouTube.\n"
            "5. If the audio is silent, only background noise, or unintelligible, return strictly: UNCLEAR.\n"
            "6. Return ONLY the final transcript text—no labels, no quotes, no commentary."
        )
        parts = [
            types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
            types.Part.from_text(text=prompt),
        ]
        last_exc: Optional[Exception] = None
        for model_name in self._candidate_models("transcribe"):
            try:
                resp = client.models.generate_content(
                    model=model_name,
                    contents=parts,
                    config=types.GenerateContentConfig(temperature=0.0, max_output_tokens=256),
                )
                transcript = (getattr(resp, "text", None) or "").strip()
                if (
                    (transcript.startswith('"') and transcript.endswith('"'))
                    or (transcript.startswith("'") and transcript.endswith("'"))
                ) and len(transcript) >= 2:
                    transcript = transcript[1:-1].strip()
                if not transcript or transcript.upper() == "UNCLEAR":
                    return "", "unclear"
                detected = analyze_message_language(transcript).style
                return transcript, detected
            except Exception as exc:
                last_exc = exc
                self._mark_cooldown(model_name, exc)
                if self._is_retryable_model_error(exc):
                    continue
                raise self._to_http_exception(exc) from exc
        if last_exc is not None:
            raise self._to_http_exception(last_exc) from last_exc
        return "", "unclear"


gemini_service = GeminiService()
