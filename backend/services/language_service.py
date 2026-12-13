"""
Centralized Language Intelligence Engine for LUNA AI.

Detects communication language & style dynamically per message across:
- English (conversational & formal)
- Tamil (conversational & formal, Unicode script)
- Tanglish (Tamil written with English characters / mixed with English)
- Mixed Tamil-English code-switched sentences

Also handles clause-level TTS language segmentation for crystal-clear mixed audio.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Optional, Tuple

LanguageStyle = Literal[
    "en_conversational",
    "en_formal",
    "ta_conversational",
    "ta_formal",
    "tanglish",
    "mixed_ta_en",
]

_TAMIL_UNICODE_RE = re.compile(r"[\u0B80-\u0BFF]")
_ASCII_WORD_RE = re.compile(r"\b[A-Za-z]{2,}\b")

# Comprehensive Romanized Tamil (Tanglish) lexicon (words unambiguous from standard English)
_TANGLISH_LEXICON_RE = re.compile(
    r"\b("
    r"naan|neenga|nee|avan|aval|avanga|namma|nama|enakku|enaku|unakku|unaku|"
    r"ungalukku|nammakku|indha|intha|andha|antha|idhu|ithu|adhu|athu|"
    r"idha|itha|adha|atha|adhoda|athoda|idhoda|ithoda|ennoda|unnoda|"
    r"nammada|ellarum|ellam|yaaru|yaar|"
    r"epdi|eppadi|iruka|irukka|irukku|iruku|irukken|iruken|irukinga|irukkinga|"
    r"sollu|sollunga|solla|pannu|pannunga|panna|panni|pannalam|pannuren|panren|"
    r"paaru|parunga|pakka|kodu|kodunga|kathuko|kathukonga|kathukodunga|kathukalam|"
    r"theriyuma|theriyala|theriyum|puriyala|puriyudha|purinjidha|"
    r"venum|vendam|mudiyuma|mudiyala|mudiyum|vaanga|ponga|kelu|kelunga|"
    r"vaikkum|aagum|agum|aachu|aayiduchi|"
    r"vanakkam|nandri|konjam|romba|seri|sari|illa|illai|aama|kitta|kooda|kuda|"
    r"mela|keezha|pakkam|pathi|paththi|patti|nalla|pudichiruku|yosika|"
    r"appadiya|apdi|ipdi|thaan|mattum|matum|maari|enna|eppo|enga|ethuku|edhu|"
    r"oru|rendu|moonu"
    r")\b",
    re.IGNORECASE,
)

# Conversational vs formal English / Tamil markers
_CONVERSATIONAL_EN_RE = re.compile(
    r"\b(hi|hello|hey|how are you|what's up|whats up|thanks|thank you|cool|awesome|great|bye|ok|okay)\b",
    re.IGNORECASE,
)
_FORMAL_TA_RE = re.compile(
    r"(விளக்கவும்|கூறுங்கள்|தெரிவிக்கவும்|இருக்கிறீர்கள்|செய்யவும்|பற்றி|உதவவும்|நன்றி)"
)

# Clean markdown/punctuation for natural speech synthesis
_HYPHEN_TAMIL_JOIN_RE = re.compile(r"([A-Za-z0-9])-([\u0B80-\u0BFF])")
_TAMIL_HYPHEN_ASCII_RE = re.compile(r"([\u0B80-\u0BFF])-([A-Za-z0-9])")

# Spoken Tanglish-to-Tamil phonetic normalization so multilingual neural TTS pronounces
# Romanized Tamil words naturally instead of reading them with English spelling rules.
_TANGLISH_SPEECH_MAP: Dict[str, str] = {
    "vanakkam": "வணக்கம்",
    "nandri": "நன்றி",
    "naan": "நான்",
    "neenga": "நீங்க",
    "neengal": "நீங்கள்",
    "unga": "உங்க",
    "ungalukku": "உங்களுக்கு",
    "unakku": "உனக்கு",
    "unnoda": "உன்னோட",
    "enakku": "எனக்கு",
    "enaku": "எனக்கு",
    "ennoda": "என்னோட",
    "namma": "நம்ம",
    "nama": "நம்ம",
    "nammakku": "நமக்கு",
    "indha": "இந்த",
    "intha": "இந்த",
    "andha": "அந்த",
    "antha": "அந்த",
    "idhu": "இது",
    "ithu": "இது",
    "idha": "இதை",
    "itha": "இதை",
    "idhoda": "இதோட",
    "adhu": "அது",
    "athu": "அது",
    "adha": "அதை",
    "atha": "அதை",
    "adhoda": "அதோட",
    "epdi": "எப்படி",
    "eppadi": "எப்படி",
    "iruka": "இருக்க",
    "irukka": "இருக்க",
    "irukku": "இருக்கு",
    "iruku": "இருக்கு",
    "irukken": "இருக்கேன்",
    "iruken": "இருக்கேன்",
    "irukinga": "இருக்கிங்க",
    "irukkinga": "இருக்கிங்க",
    "sollu": "சொல்லு",
    "sollunga": "சொல்லுங்க",
    "solla": "சொல்ல",
    "pannu": "பண்ணு",
    "pannunga": "பண்ணுங்க",
    "panna": "பண்ண",
    "panni": "பண்ணி",
    "pannalam": "பண்ணலாம்",
    "panren": "பண்றேன்",
    "pannuren": "பண்ணுறேன்",
    "paaru": "பாரு",
    "parunga": "பாருங்க",
    "kodu": "கொடு",
    "kodunga": "கொடுங்க",
    "kathuko": "கத்துக்கோ",
    "kathukonga": "கத்துக்கோங்க",
    "kathukodunga": "கத்துக்கொடுங்க",
    "kathukalam": "கத்துக்கலாம்",
    "theriyum": "தெரியும்",
    "theriyuma": "தெரியுமா",
    "theriyala": "தெரியல",
    "puriyala": "புரியல",
    "puriyudha": "புரியுதா",
    "venum": "வேணும்",
    "vendam": "வேண்டாம்",
    "mudiyum": "முடியும்",
    "mudiyuma": "முடியுமா",
    "mudiyala": "முடியல",
    "vaanga": "வாங்க",
    "ponga": "போங்க",
    "kelu": "கேளு",
    "kelunga": "கேளுங்க",
    "konjam": "கொஞ்சம்",
    "romba": "ரொம்ப",
    "seri": "சரி",
    "sari": "சரி",
    "illa": "இல்ல",
    "illai": "இல்லை",
    "aama": "ஆமா",
    "kitta": "கிட்ட",
    "kooda": "கூட",
    "pathi": "பத்தி",
    "paththi": "பத்தி",
    "patti": "பற்றி",
    "nalla": "நல்லா",
    "thaan": "தான்",
    "mattum": "மட்டும்",
    "maari": "மாதிரி",
    "enna": "என்ன",
    "eppo": "எப்போ",
    "enga": "எங்க",
    "yaaru": "யாரு",
    "yaar": "யார்",
    "oru": "ஒரு",
    "rendu": "ரெண்டு",
    "moonu": "மூணு",
}
_TANGLISH_TOKEN_RE = re.compile(
    r"\b(" + "|".join(sorted(_TANGLISH_SPEECH_MAP.keys(), key=len, reverse=True)) + r")\b",
    re.IGNORECASE,
)


def prepare_tanglish_for_speech(clean_text: str) -> str:
    """
    When speech contains Romanized Tamil (Tanglish), map known Tamil tokens into
    Tamil script ONLY inside the TTS synthesis string so LUNA's single multilingual
    female voice pronounces Tamil words natively and English terms cleanly.
    """
    if not clean_text or not _TANGLISH_LEXICON_RE.search(clean_text):
        return clean_text
    return _TANGLISH_TOKEN_RE.sub(
        lambda m: _TANGLISH_SPEECH_MAP.get(m.group(0).lower(), m.group(0)),
        clean_text,
    )


@dataclass(frozen=True)
class LanguageAnalysis:
    style: LanguageStyle
    base_language: Literal["en", "ta"]
    confidence: str
    reason: str


def _is_neutral_short_reply(text: str) -> bool:
    tokens = re.findall(r"[A-Za-z0-9\u0B80-\u0BFF]+", text.strip().lower())
    if not tokens or len(tokens) > 3:
        return False
    neutral_set = {
        "ok",
        "okay",
        "yes",
        "yeah",
        "no",
        "hmm",
        "sure",
        "continue",
        "more",
        "next",
        "why",
        "1",
        "2",
        "3",
    }
    return all(t in neutral_set or t.isdigit() for t in tokens)


def analyze_message_language(
    text: str,
    history_messages: Optional[List[Dict[str, Any]]] = None,
) -> LanguageAnalysis:
    """
    Detect language and conversational style purely from the user's message,
    falling back to recent conversation style ONLY for ultra-short neutral replies
    like 'Ok', 'Yes', or 'More'. Never forces UI language over user input.
    """
    cleaned = (text or "").strip()
    if not cleaned:
        return LanguageAnalysis(
            style="en_conversational",
            base_language="en",
            confidence="low",
            reason="empty_input",
        )

    tamil_chars = _TAMIL_UNICODE_RE.findall(cleaned)
    ascii_words = _ASCII_WORD_RE.findall(cleaned)

    # 1. Tamil Unicode Script (pure Tamil or mixed Tamil + English)
    if tamil_chars:
        if len(ascii_words) >= 3:
            return LanguageAnalysis(
                style="mixed_ta_en",
                base_language="ta",
                confidence="high",
                reason="tamil_script_with_english_terms",
            )
        style: LanguageStyle = (
            "ta_formal" if _FORMAL_TA_RE.search(cleaned) else "ta_conversational"
        )
        return LanguageAnalysis(
            style=style,
            base_language="ta",
            confidence="high",
            reason="tamil_unicode_script",
        )

    # 2. Tanglish (Tamil words in Roman script, standalone or mixed with English)
    if _TANGLISH_LEXICON_RE.search(cleaned):
        return LanguageAnalysis(
            style="tanglish",
            base_language="en",
            confidence="high",
            reason="tanglish_lexicon_match",
        )

    # 3. Ultra-short neutral replies ("Ok", "Yes", "More", "2") inherit previous user style
    if _is_neutral_short_reply(cleaned) and history_messages:
        for prev in reversed(history_messages[-6:]):
            if prev.get("role") == "user" and prev.get("content"):
                prev_analysis = analyze_message_language(prev["content"], history_messages=None)
                if prev_analysis.style != "en_conversational":
                    return LanguageAnalysis(
                        style=prev_analysis.style,
                        base_language=prev_analysis.base_language,
                        confidence="context",
                        reason="short_neutral_inherited_from_context",
                    )
                break

    # 4. English (conversational vs formal/analytical)
    if _CONVERSATIONAL_EN_RE.search(cleaned) and len(ascii_words) <= 10:
        return LanguageAnalysis(
            style="en_conversational",
            base_language="en",
            confidence="high",
            reason="english_conversational",
        )

    return LanguageAnalysis(
        style="en_formal",
        base_language="en",
        confidence="high",
        reason="english_default",
    )


def build_language_directive(analysis: LanguageAnalysis) -> str:
    """Generate precise language & style instructions matching the user's exact communication style."""
    style = analysis.style
    if style == "ta_formal":
        return (
            "Language Instruction: Reply naturally in polite, clear Tamil (தமிழ் script) matching the user's tone. "
            "Keep technical identifiers or fenced code blocks in English only where needed. "
            "Provide ONE coherent response without redundant English translations."
        )
    if style == "ta_conversational":
        return (
            "Language Instruction: Reply warmly and naturally in conversational Tamil (தமிழ் script) matching the user's friendly tone "
            "(avoid overly stiff literary Tamil when casual Tamil fits better). "
            "Provide ONE coherent response without redundant English translations."
        )
    if style == "mixed_ta_en":
        return (
            "Language Instruction: The user mixed Tamil script and English in one sentence. "
            "Understand both seamlessly and reply with ONE natural, unified Tamil (தமிழ்) response integrating English technical terms smoothly. "
            "NEVER split your answer into separate duplicate Tamil and English sections."
        )
    if style == "tanglish":
        return (
            "Language Instruction: The user is communicating in Tanglish (Tamil written in English characters, mixed with English). "
            "Understand the exact meaning and respond naturally in conversational Tanglish using English letters mixed naturally with English technical terms "
            "(for example: 'Naan nalla irukken! Neenga epdi irukkinga?' or 'Python programming oru popular language. Idha use panni web apps create pannalam.'). "
            "CRITICAL: Do NOT switch to Tamil Unicode script, do NOT answer in English-only unless the user switched back to English, "
            "and do NOT provide duplicate separate translations."
        )
    if style == "en_conversational":
        return (
            "Language Instruction: Reply in warm, crisp, natural conversational English. "
            "Do NOT output Tamil or Tanglish unless the user asks for it."
        )
    return (
        "Language Instruction: Reply in clear, articulate, well-structured English. "
        "Do NOT output Tamil or Tanglish unless the user asks for it."
    )


def clean_text_for_tts(markdown_text: str) -> str:
    """Normalize markdown, tables, LaTeX math, URLs, and Tamil-English hyphenation for crystal-clear speech."""
    text = re.sub(r"```[\s\S]*?```", " Code block omitted for speech. ", markdown_text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"(?m)^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$", " ", text)
    text = re.sub(r"\$\$([\s\S]*?)\$\$", r" \1 ", text)
    text = re.sub(r"\$([^$\n]+)\$", r" \1 ", text)
    text = re.sub(r"\\(?:frac|sqrt|times|cdot|approx|neq|leq|geq)\b", " ", text)
    text = text.replace("\\(", " ").replace("\\)", " ").replace("\\[", " ").replace("\\]", " ")
    text = _HYPHEN_TAMIL_JOIN_RE.sub(r"\1 \2", text)
    text = _TAMIL_HYPHEN_ASCII_RE.sub(r"\1 \2", text)
    text = re.sub(r"(?m)^\s*[-*•+]\s+", "", text)
    text = re.sub(r"\s+[-–—]\s+", ", ", text)
    text = re.sub(r"\s*\|\s*", ", ", text)
    text = re.sub(r"[#*_~>•⚠️🛡️]+", " ", text)
    text = re.sub(r"([.!?।:;])\s*\n+", r"\1 ", text)
    text = re.sub(r"\n+", ". ", text)
    text = re.sub(r"([.!?;:])\s*\.", r"\1", text)
    text = re.sub(r"\.{2,}", ".", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:3000]


def segment_text_for_tts(
    clean_text: str,
) -> List[Tuple[str, Literal["en", "ta", "tanglish"]]]:
    """
    Split a cleaned multi-sentence response into language-homogeneous chunks
    while keeping numbered list prefixes intact for natural speech cadence.
    """
    raw_sentences = re.split(r"(?<!\b\d)(?<!\.\d)(?<=[.!?।])\s+", clean_text.strip())
    segments: List[Tuple[str, Literal["en", "ta", "tanglish"]]] = []

    for sent in raw_sentences:
        part = sent.strip()
        if not part or not re.search(r"[A-Za-z0-9\u0B80-\u0BFF]", part):
            continue
        if _TAMIL_UNICODE_RE.search(part):
            seg_lang: Literal["en", "ta", "tanglish"] = "ta"
        elif _TANGLISH_LEXICON_RE.search(part):
            seg_lang = "tanglish"
        else:
            seg_lang = "en"

        # Coalesce adjacent segments of the exact same TTS language to keep playback gapless
        if segments and segments[-1][1] == seg_lang and (len(segments[-1][0]) + len(part)) < 450:
            prev_txt, _ = segments[-1]
            segments[-1] = (f"{prev_txt} {part}", seg_lang)
        else:
            segments.append((part, seg_lang))

    return segments
