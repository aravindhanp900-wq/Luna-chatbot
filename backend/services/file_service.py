"""
Universal File Upload, Security Validation, Content Extraction, and Chunk Retrieval Service.

Supports documents (PDF incl. scanned OCR handoff, DOC, DOCX, TXT, MD, RTF),
spreadsheets (XLS, XLSX, CSV, ODS), presentations (PPT, PPTX, ODP),
images (PNG, JPG, JPEG, WEBP, GIF), source code & structured data
(PY, JS, JSX, TS, TSX, HTML, CSS, JSON, XML, SQL, JAVA, C, CPP),
safe archives (ZIP), audio (MP3, WAV, M4A, OGG), and video (MP4, MOV, WEBM).
"""

from __future__ import annotations

import csv
import io
import os
import re
import uuid
import wave
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, UploadFile, status
from PIL import Image, UnidentifiedImageError

try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None  # type: ignore

try:
    from docx import Document
except ImportError:
    Document = None  # type: ignore

try:
    import openpyxl
except ImportError:
    openpyxl = None  # type: ignore

try:
    import xlrd
except ImportError:
    xlrd = None  # type: ignore

try:
    from pptx import Presentation
except ImportError:
    Presentation = None  # type: ignore

from config import get_settings
from models.schemas import FileCategory

MAX_STORED_EXTRACTED_CHARS = 60000
MAX_ZIP_ENTRIES = 80
MAX_ZIP_DECOMPRESSED_BYTES = 15 * 1024 * 1024

ALLOWED_EXTENSIONS: Dict[str, Tuple[FileCategory, str, List[str]]] = {
    # Images
    ".png": ("image", "image/png", ["image/png"]),
    ".jpg": ("image", "image/jpeg", ["image/jpeg", "image/jpg", "image/pjpeg"]),
    ".jpeg": ("image", "image/jpeg", ["image/jpeg", "image/jpg", "image/pjpeg"]),
    ".webp": ("image", "image/webp", ["image/webp"]),
    ".gif": ("image", "image/gif", ["image/gif"]),
    # Documents
    ".pdf": ("pdf", "application/pdf", ["application/pdf", "application/x-pdf"]),
    ".doc": (
        "document",
        "application/msword",
        ["application/msword", "application/vnd.ms-word"],
    ),
    ".docx": (
        "document",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        [
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/zip",
        ],
    ),
    ".txt": ("text", "text/plain", ["text/plain"]),
    ".md": ("text", "text/markdown", ["text/markdown", "text/x-markdown", "text/plain"]),
    ".rtf": ("document", "application/rtf", ["application/rtf", "text/rtf", "text/plain"]),
    # Spreadsheets
    ".xls": (
        "spreadsheet",
        "application/vnd.ms-excel",
        ["application/vnd.ms-excel", "application/excel", "application/x-msexcel"],
    ),
    ".xlsx": (
        "spreadsheet",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        [
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/zip",
        ],
    ),
    ".csv": (
        "spreadsheet",
        "text/csv",
        ["text/csv", "application/csv", "application/vnd.ms-excel", "text/plain"],
    ),
    ".ods": (
        "spreadsheet",
        "application/vnd.oasis.opendocument.spreadsheet",
        ["application/vnd.oasis.opendocument.spreadsheet", "application/zip"],
    ),
    # Presentations
    ".ppt": (
        "presentation",
        "application/vnd.ms-powerpoint",
        ["application/vnd.ms-powerpoint", "application/powerpoint"],
    ),
    ".pptx": (
        "presentation",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        [
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "application/zip",
        ],
    ),
    ".odp": (
        "presentation",
        "application/vnd.oasis.opendocument.presentation",
        ["application/vnd.oasis.opendocument.presentation", "application/zip"],
    ),
    # Code & Data
    ".py": ("code", "text/x-python", ["text/x-python", "application/x-python-code", "text/plain"]),
    ".js": ("code", "application/javascript", ["application/javascript", "text/javascript", "text/plain"]),
    ".jsx": ("code", "text/jsx", ["text/jsx", "application/javascript", "text/javascript", "text/plain"]),
    ".ts": ("code", "application/typescript", ["application/typescript", "text/typescript", "video/mp2t", "text/plain"]),
    ".tsx": ("code", "text/tsx", ["text/tsx", "application/typescript", "text/plain"]),
    ".html": ("code", "text/html", ["text/html", "text/plain"]),
    ".css": ("code", "text/css", ["text/css", "text/plain"]),
    ".json": ("code", "application/json", ["application/json", "text/json", "text/plain"]),
    ".xml": ("code", "application/xml", ["application/xml", "text/xml", "text/plain"]),
    ".sql": ("code", "application/sql", ["application/sql", "text/x-sql", "text/plain"]),
    ".java": ("code", "text/x-java-source", ["text/x-java-source", "text/x-java", "text/plain"]),
    ".c": ("code", "text/x-c", ["text/x-c", "text/x-csrc", "text/plain"]),
    ".cpp": ("code", "text/x-c++src", ["text/x-c++src", "text/x-c++", "text/plain"]),
    ".zip": (
        "archive",
        "application/zip",
        ["application/zip", "application/x-zip-compressed", "multipart/x-zip"],
    ),
    # Audio
    ".mp3": ("audio", "audio/mpeg", ["audio/mpeg", "audio/mp3"]),
    ".wav": ("audio", "audio/wav", ["audio/wav", "audio/x-wav", "audio/wave"]),
    ".m4a": ("audio", "audio/mp4", ["audio/mp4", "audio/x-m4a", "audio/m4a", "video/mp4"]),
    ".ogg": ("audio", "audio/ogg", ["audio/ogg", "application/ogg"]),
    # Video
    ".mp4": ("video", "video/mp4", ["video/mp4", "application/mp4"]),
    ".mov": ("video", "video/quicktime", ["video/quicktime"]),
    ".webm": ("video", "video/webm", ["video/webm", "audio/webm"]),
}

_GENERIC_BROWSER_MIMES = {"", "application/octet-stream", "binary/octet-stream"}
_ZIP_BASED_EXTENSIONS = {".docx", ".xlsx", ".pptx", ".ods", ".odp", ".zip"}


def _sanitize_filename(filename: str) -> str:
    base = Path(filename or "upload").name
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base).lstrip(".")
    return cleaned[:120] or "upload"


def _validate_not_executable(content: bytes, ext: str) -> None:
    if len(content) >= 2 and content[:2] == b"MZ":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Executable binaries are prohibited (disguised as {ext}).",
        )
    if len(content) >= 4 and content[:4] in (
        b"\x7fELF",
        b"\xfe\xed\xfa\xce",
        b"\xfe\xed\xfa\xcf",
        b"\xca\xfe\xba\xbe",
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Compiled native binaries are prohibited (disguised as {ext}).",
        )


def _decode_text(content: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "utf-16", "latin-1"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Unable to decode text content safely.",
    )


def _extract_pdf(content: bytes) -> Tuple[str, str]:
    if not content.lstrip().startswith(b"%PDF-"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file does not have a valid PDF signature.",
        )
    if PdfReader is None:
        raise RuntimeError("pypdf is not installed. Run pip install -r requirements.txt.")
    reader = PdfReader(io.BytesIO(content))
    total_pages = len(reader.pages)
    pages_text: List[str] = []
    for idx, page in enumerate(reader.pages[:60]):
        txt = (page.extract_text() or "").strip()
        if txt:
            pages_text.append(f"[Page {idx + 1} of {total_pages}]\n{txt}")
    joined = "\n\n".join(pages_text)[:MAX_STORED_EXTRACTED_CHARS]
    if not joined.strip():
        return (
            f"[Scanned/Image PDF ({total_pages} page(s)) — attached natively for visual OCR analysis.]",
            "ocr_ready",
        )
    if total_pages > 60:
        joined += f"\n\n[Note: Extracted first 60 of {total_pages} total pages.]"
    return joined[:MAX_STORED_EXTRACTED_CHARS], "ready"


def _extract_docx(content: bytes) -> str:
    if Document is None:
        raise RuntimeError("python-docx is not installed.")
    doc = Document(io.BytesIO(content))
    parts: List[str] = []
    for p in doc.paragraphs:
        txt = p.text.strip()
        if not txt:
            continue
        style_name = (p.style.name if p.style else "") or ""
        if style_name.lower().startswith("heading"):
            parts.append(f"## {txt}")
        else:
            parts.append(txt)

    for t_idx, table in enumerate(doc.tables[:30], start=1):
        rows_out: List[str] = []
        for row in table.rows[:200]:
            cells = [" ".join(c.text.split()) for c in row.cells]
            if any(cells):
                rows_out.append(" | ".join(cells))
        if rows_out:
            parts.append(f"[Table {t_idx}]\n" + "\n".join(rows_out))
    return "\n".join(parts)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_legacy_ole_text(content: bytes, label: str) -> str:
    """Safely extract readable text runs from legacy .doc/.ppt binary OLE files."""
    if not content.startswith(b"\xd0\xcf\x11\xe0"):
        # Might actually be RTF or plain text misnamed .doc
        if content.lstrip().startswith(b"{\\rtf"):
            return _extract_rtf(content)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid or corrupted legacy {label} binary file.",
        )
    utf16_runs = re.findall(rb"(?:[\x20-\x7e]\x00){4,}", content)
    ascii_runs = re.findall(rb"[\x20-\x7e\r\n]{6,}", content)
    segments: List[str] = []
    for run in utf16_runs[:500]:
        decoded = run.decode("utf-16-le", errors="ignore").strip()
        if decoded and "Microsoft" not in decoded[:20]:
            segments.append(decoded)
    if not segments:
        for run in ascii_runs[:500]:
            decoded = run.decode("latin-1", errors="ignore").strip()
            if decoded:
                segments.append(decoded)
    joined = "\n".join(dict.fromkeys(segments))[:MAX_STORED_EXTRACTED_CHARS]
    if not joined.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Could not extract readable text from legacy {label} file. Save as modern Office XML or PDF.",
        )
    return joined


def _extract_rtf(content: bytes) -> str:
    raw = content.decode("latin-1", errors="ignore")
    # Drop binary destination groups like fonttbl, colortbl, stylesheet, info
    cleaned = re.sub(r"\{\\\*(?:[^{}]|\{[^{}]*\})*\}", "", raw)
    cleaned = re.sub(
        r"\{\\(?:fonttbl|colortbl|stylesheet|pict|object)(?:[^{}]|\{[^{}]*\})*\}",
        "",
        cleaned,
    )
    cleaned = re.sub(r"\\par\b|\\line\b", "\n", cleaned)
    cleaned = re.sub(r"\\tab\b", "\t", cleaned)
    cleaned = re.sub(
        r"\\'([0-9a-fA-F]{2})",
        lambda m: bytes.fromhex(m.group(1)).decode("cp1252", errors="ignore"),
        cleaned,
    )
    cleaned = re.sub(r"\\u(-?\d+)\??", lambda m: chr(int(m.group(1)) & 0xFFFF), cleaned)
    cleaned = re.sub(r"\\[a-zA-Z]+-?\d* ?", "", cleaned)
    cleaned = cleaned.replace("{", "").replace("}", "")
    lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip()]
    return "\n".join(lines)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_xlsx(content: bytes) -> str:
    if openpyxl is None:
        raise RuntimeError("openpyxl is not installed.")
    wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    out: List[str] = []
    total_rows = 0
    try:
        for sheet_name in wb.sheetnames[:20]:
            ws = wb[sheet_name]
            sheet_lines: List[str] = [f"[Sheet: {sheet_name}]"]
            for row in ws.iter_rows(values_only=True):
                vals = ["" if v is None else str(v).strip() for v in row[:40]]
                if not any(vals):
                    continue
                sheet_lines.append(" | ".join(vals))
                total_rows += 1
                if total_rows >= 1500:
                    sheet_lines.append("[... truncated after 1500 non-empty rows ...]")
                    break
            if len(sheet_lines) > 1:
                out.append("\n".join(sheet_lines))
            if total_rows >= 1500:
                break
    finally:
        wb.close()
    return "\n\n".join(out)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_xls(content: bytes) -> str:
    if xlrd is None:
        raise RuntimeError("xlrd is not installed.")
    wb = xlrd.open_workbook(file_contents=content)
    out: List[str] = []
    total_rows = 0
    for s_idx in range(min(wb.nsheets, 20)):
        ws = wb.sheet_by_index(s_idx)
        sheet_lines: List[str] = [f"[Sheet: {ws.name}]"]
        for r_idx in range(ws.nrows):
            vals = [str(ws.cell_value(r_idx, c_idx)).strip() for c_idx in range(min(ws.ncols, 40))]
            if not any(vals):
                continue
            sheet_lines.append(" | ".join(vals))
            total_rows += 1
            if total_rows >= 1500:
                break
        if len(sheet_lines) > 1:
            out.append("\n".join(sheet_lines))
        if total_rows >= 1500:
            break
    return "\n\n".join(out)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_csv(content: bytes) -> str:
    text = _decode_text(content)
    reader = csv.reader(io.StringIO(text))
    lines: List[str] = []
    for idx, row in enumerate(reader):
        if idx >= 1500:
            lines.append("[... truncated after 1500 CSV rows ...]")
            break
        cleaned = [cell.strip() for cell in row[:40]]
        if any(cleaned):
            lines.append(" | ".join(cleaned))
    return "\n".join(lines)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_ods(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as zf:
        if "content.xml" not in zf.namelist():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid ODS spreadsheet archive.",
            )
        xml_bytes = zf.read("content.xml")
    root = ET.fromstring(xml_bytes)
    out: List[str] = []
    for tbl in root.iter():
        if tbl.tag.endswith("}table"):
            t_name = next((v for k, v in tbl.attrib.items() if k.endswith("}name")), "Sheet")
            rows_txt: List[str] = [f"[Sheet: {t_name}]"]
            for child in tbl:
                if child.tag.endswith("}table-row"):
                    cells: List[str] = []
                    for cell in child:
                        if cell.tag.endswith("}table-cell"):
                            c_txt = " ".join("".join(cell.itertext()).split())
                            cells.append(c_txt)
                    if any(cells):
                        rows_txt.append(" | ".join(cells))
                if len(rows_txt) > 800:
                    break
            if len(rows_txt) > 1:
                out.append("\n".join(rows_txt))
    return "\n\n".join(out)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_pptx(content: bytes) -> str:
    if Presentation is None:
        raise RuntimeError("python-pptx is not installed.")
    prs = Presentation(io.BytesIO(content))
    slides_out: List[str] = []
    for s_idx, slide in enumerate(prs.slides, start=1):
        if s_idx > 100:
            break
        items: List[str] = [f"[Slide {s_idx}]"]
        for shape in slide.shapes:
            if shape.has_text_frame:
                for p in shape.text_frame.paragraphs:
                    txt = p.text.strip()
                    if txt:
                        items.append(txt)
            if shape.has_table:
                for row in shape.table.rows:
                    vals = [" ".join(c.text.split()) for c in row.cells]
                    if any(vals):
                        items.append(" | ".join(vals))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                items.append(f"Speaker Notes: {notes}")
        if len(items) > 1:
            slides_out.append("\n".join(items))
    return "\n\n".join(slides_out)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_odp(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as zf:
        if "content.xml" not in zf.namelist():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid ODP presentation archive.",
            )
        xml_bytes = zf.read("content.xml")
    root = ET.fromstring(xml_bytes)
    slides_out: List[str] = []
    slide_idx = 0
    for elem in root.iter():
        if elem.tag.endswith("}page"):
            slide_idx += 1
            txt = "\n".join(
                line.strip()
                for line in "".join(elem.itertext()).splitlines()
                if line.strip()
            )
            if txt:
                slides_out.append(f"[Slide {slide_idx}]\n{txt}")
    return "\n\n".join(slides_out)[:MAX_STORED_EXTRACTED_CHARS]


def _extract_zip_safe(content: bytes) -> str:
    """Safely inspect archive entries (zip-bomb & traversal protected), never executing contents."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded ZIP archive is corrupted.",
        ) from exc

    manifest: List[str] = []
    inner_extracts: List[str] = []
    total_decompressed = 0

    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"ZIP archive has too many entries ({len(infos)} > {MAX_ZIP_ENTRIES}).",
            )
        for info in infos:
            name = info.filename
            # Path traversal guard
            norm = Path(name)
            if norm.is_absolute() or ".." in norm.parts or name.startswith(("/", "\\")):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Unsafe path in ZIP archive rejected: {name}",
                )
            if info.is_dir():
                continue
            total_decompressed += info.file_size
            if total_decompressed > MAX_ZIP_DECOMPRESSED_BYTES:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="ZIP uncompressed payload exceeds 15 MB safety limit.",
                )
            manifest.append(f"- {name} ({info.file_size} bytes)")
            inner_ext = norm.suffix.lower()
            if inner_ext == ".zip":
                continue  # Avoid recursive zip bombs
            if inner_ext in ALLOWED_EXTENSIONS and info.file_size <= 4 * 1024 * 1024:
                inner_bytes = zf.read(info)
                cat = ALLOWED_EXTENSIONS[inner_ext][0]
                if cat in ("text", "code"):
                    txt = _decode_text(inner_bytes)[:4000]
                    inner_extracts.append(f"=== Archive Entry: {name} ===\n{txt}")
                elif inner_ext == ".csv":
                    inner_extracts.append(f"=== Archive Entry: {name} ===\n{_extract_csv(inner_bytes)[:4000]}")
                elif inner_ext == ".pdf":
                    txt, _ = _extract_pdf(inner_bytes)
                    inner_extracts.append(f"=== Archive Entry: {name} ===\n{txt[:4000]}")
                elif inner_ext == ".docx":
                    inner_extracts.append(f"=== Archive Entry: {name} ===\n{_extract_docx(inner_bytes)[:4000]}")
                elif inner_ext == ".xlsx":
                    inner_extracts.append(f"=== Archive Entry: {name} ===\n{_extract_xlsx(inner_bytes)[:4000]}")
                elif inner_ext == ".pptx":
                    inner_extracts.append(f"=== Archive Entry: {name} ===\n{_extract_pptx(inner_bytes)[:4000]}")

    sections = ["[ZIP Archive Contents]\n" + ("\n".join(manifest) or "(empty archive)")]
    if inner_extracts:
        sections.append("\n\n".join(inner_extracts))
    return "\n\n".join(sections)[:MAX_STORED_EXTRACTED_CHARS]


def _validate_image(content: bytes) -> str:
    try:
        with Image.open(io.BytesIO(content)) as img:
            fmt = img.format or "IMAGE"
            width, height = img.size
            img.verify()
        return f"Image metadata: {width}x{height} {fmt}"
    except (UnidentifiedImageError, Exception) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is not a valid or supported image.",
        ) from exc


def _validate_and_describe_audio(content: bytes, ext: str) -> str:
    if ext == ".wav":
        if not (len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WAVE"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid WAV audio header.",
            )
        try:
            with wave.open(io.BytesIO(content), "rb") as w:
                sr = w.getframerate()
                ch = w.getnchannels()
                dur = round(w.getnframes() / float(max(1, sr)), 2)
                return f"WAV audio ({dur}s, {sr} Hz, {ch} ch) — attached for neural listening & transcription."
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Corrupted WAV audio file.",
            ) from exc

    if ext == ".mp3":
        has_id3 = content[:3] == b"ID3"
        has_sync = len(content) >= 2 and content[0] == 0xFF and (content[1] & 0xE0) == 0xE0
        if not (has_id3 or has_sync):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid MP3 audio file.",
            )
        return f"MP3 audio ({round(len(content) / 1024, 1)} KB) — attached for neural listening & transcription."

    if ext == ".ogg":
        if not content.startswith(b"OggS"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid OGG audio header.",
            )
        return f"OGG audio ({round(len(content) / 1024, 1)} KB) — attached for neural listening & transcription."

    if ext == ".m4a":
        if b"ftyp" not in content[:32]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid M4A/MP4 audio container.",
            )
        return f"M4A audio ({round(len(content) / 1024, 1)} KB) — attached for neural listening & transcription."

    return "Audio file attached for analysis."


def _validate_and_describe_video(content: bytes, ext: str) -> str:
    if ext in (".mp4", ".mov"):
        if b"ftyp" not in content[:32]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid {ext.upper()} video container.",
            )
        return f"{ext.lstrip('.').upper()} video ({round(len(content) / (1024 * 1024), 2)} MB) — attached for multimodal video/audio inspection."
    if ext == ".webm":
        if not content.startswith(b"\x1a\x45\xdf\xa3"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid WEBM video container.",
            )
        return f"WEBM video ({round(len(content) / (1024 * 1024), 2)} MB) — attached for multimodal video/audio inspection."
    return "Video file attached."


def select_relevant_excerpt(
    extracted_text: str,
    query: str = "",
    max_chars: int = 18000,
) -> str:
    """
    For large files, chunk preserving structural markers (pages/sheets/slides/code lines)
    and return the opening overview chunk plus the highest query-relevant chunks.
    """
    text = (extracted_text or "").strip()
    if not text or len(text) <= max_chars:
        return text

    raw_sections = re.split(r"(?=\[(?:Page |Sheet: |Slide |Table |ZIP ))", text)
    chunks: List[str] = []
    buf = ""
    chunk_size = 1800

    for sec in raw_sections:
        if len(sec) > chunk_size * 1.5:
            if buf:
                chunks.append(buf.strip())
                buf = ""
            start = 0
            while start < len(sec):
                chunks.append(sec[start : start + chunk_size].strip())
                if start + chunk_size >= len(sec):
                    break
                start += chunk_size - 200
        elif len(buf) + len(sec) > chunk_size and buf:
            chunks.append(buf.strip())
            buf = sec
        else:
            buf += ("\n\n" if buf else "") + sec
    if buf.strip():
        chunks.append(buf.strip())

    if len(chunks) <= 1:
        return text[:max_chars]

    query_terms = {
        w
        for w in re.findall(r"[A-Za-z0-9\u0B80-\u0BFF]{3,}", (query or "").lower())
    }
    scored: List[Tuple[int, int]] = []
    for idx, ch in enumerate(chunks):
        if idx == 0:
            continue
        low = ch.lower()
        hits = sum(1 for term in query_terms if term in low)
        scored.append((hits, idx))

    scored.sort(key=lambda item: (-item[0], item[1]))
    chosen_indices = [0]
    used_chars = len(chunks[0])
    for _, idx in scored:
        add_len = len(chunks[idx]) + 24
        if used_chars + add_len > max_chars:
            continue
        chosen_indices.append(idx)
        used_chars += add_len

    chosen_indices.sort()
    parts = [chunks[i] for i in chosen_indices]
    omitted = len(chunks) - len(chosen_indices)
    if omitted > 0:
        parts.append(f"[{omitted} additional document section(s) omitted to fit context budget.]")
    return "\n\n".join(parts)


class FileService:
    """Handles validation, secure storage, text/metadata extraction, and user access checks."""

    async def save_upload(
        self,
        db: Any,
        user_id: str,
        upload: UploadFile,
        conversation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        settings = get_settings()
        original_name = _sanitize_filename(upload.filename or "file")
        ext = Path(original_name).suffix.lower()

        if ext not in ALLOWED_EXTENSIONS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Unsupported file format '{ext or 'unknown'}'. "
                    f"Supported: {', '.join(sorted(ALLOWED_EXTENSIONS.keys()))}"
                ),
            )

        category, canonical_mime, allowed_mimes = ALLOWED_EXTENSIONS[ext]
        raw_mime = (upload.content_type or "").split(";")[0].strip().lower()
        if raw_mime not in _GENERIC_BROWSER_MIMES and raw_mime not in allowed_mimes:
            # Allow generic text/* for code/text files when browsers guess text/plain
            if not (category in ("text", "code") and raw_mime.startswith("text/")):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid MIME type '{raw_mime}' for {ext} file.",
                )
        effective_mime = raw_mime if raw_mime not in _GENERIC_BROWSER_MIMES else canonical_mime

        content = await upload.read()
        size_bytes = len(content)
        if size_bytes == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Uploaded file is empty.",
            )
        if size_bytes > settings.max_upload_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"File exceeds maximum allowed size of {settings.MAX_UPLOAD_SIZE_MB} MB.",
            )

        _validate_not_executable(content, ext)

        if ext in _ZIP_BASED_EXTENSIONS and not content.startswith(b"PK"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Uploaded {ext} file does not match valid Office/ZIP archive structure.",
            )

        extracted_text = ""
        processing_status = "ready"

        try:
            if category == "image":
                extracted_text = _validate_image(content)
                processing_status = "multimodal_ready"
            elif ext == ".pdf":
                extracted_text, processing_status = _extract_pdf(content)
            elif ext == ".docx":
                extracted_text = _extract_docx(content)
            elif ext == ".doc":
                extracted_text = _extract_legacy_ole_text(content, ".doc")
            elif ext == ".rtf":
                extracted_text = _extract_rtf(content)
            elif ext == ".xlsx":
                extracted_text = _extract_xlsx(content)
            elif ext == ".xls":
                extracted_text = _extract_xls(content)
            elif ext == ".csv":
                extracted_text = _extract_csv(content)
            elif ext == ".ods":
                extracted_text = _extract_ods(content)
            elif ext == ".pptx":
                extracted_text = _extract_pptx(content)
            elif ext == ".ppt":
                extracted_text = _extract_legacy_ole_text(content, ".ppt")
            elif ext == ".odp":
                extracted_text = _extract_odp(content)
            elif ext == ".zip":
                extracted_text = _extract_zip_safe(content)
            elif category in ("text", "code"):
                extracted_text = _decode_text(content)[:MAX_STORED_EXTRACTED_CHARS]
            elif category == "audio":
                extracted_text = _validate_and_describe_audio(content, ext)
                processing_status = "multimodal_ready"
            elif category == "video":
                extracted_text = _validate_and_describe_video(content, ext)
                processing_status = "multimodal_ready"
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Failed to process {original_name}: {exc}",
            ) from exc

        user_upload_dir = (Path(settings.UPLOAD_DIR) / _sanitize_filename(user_id)).resolve()
        user_upload_dir.mkdir(parents=True, exist_ok=True)
        stored_name = f"{uuid.uuid4().hex}_{original_name}"
        stored_path = (user_upload_dir / stored_name).resolve()
        stored_path.relative_to(user_upload_dir)  # Path traversal invariant
        stored_path.write_bytes(content)

        now = datetime.now(timezone.utc)
        doc = {
            "user_id": user_id,
            "conversation_id": conversation_id,
            "filename": original_name,
            "stored_path": str(stored_path),
            "content_type": effective_mime,
            "size_bytes": size_bytes,
            "file_category": category,
            "processing_status": processing_status,
            "extracted_text": extracted_text,
            "created_at": now,
        }
        result = db["files"].insert_one(doc)
        doc["_id"] = result.inserted_id
        return self.serialize_file(doc)

    def save_generated_bytes(
        self,
        db: Any,
        user_id: str,
        filename: str,
        content: bytes,
        content_type: str = "image/png",
        category: FileCategory = "image",
        extracted_text: str = "",
    ) -> Dict[str, Any]:
        """Persist generated local bytes (e.g., host screenshot) as a user file."""
        settings = get_settings()
        safe_name = _sanitize_filename(filename)
        user_upload_dir = (Path(settings.UPLOAD_DIR) / _sanitize_filename(user_id)).resolve()
        user_upload_dir.mkdir(parents=True, exist_ok=True)
        stored_name = f"{uuid.uuid4().hex}_{safe_name}"
        stored_path = (user_upload_dir / stored_name).resolve()
        stored_path.relative_to(user_upload_dir)
        stored_path.write_bytes(content)

        now = datetime.now(timezone.utc)
        doc = {
            "user_id": user_id,
            "conversation_id": None,
            "filename": safe_name,
            "stored_path": str(stored_path),
            "content_type": content_type,
            "size_bytes": len(content),
            "file_category": category,
            "processing_status": "multimodal_ready" if category == "image" else "ready",
            "extracted_text": extracted_text,
            "created_at": now,
        }
        result = db["files"].insert_one(doc)
        doc["_id"] = result.inserted_id
        return self.serialize_file(doc)

    def attach_files_to_conversation(
        self, db: Any, user_id: str, file_ids: List[str], conversation_id: str
    ) -> None:
        if not file_ids or not conversation_id:
            return
        clean_ids = [fid.strip() for fid in file_ids if fid and fid.strip()]
        if not clean_ids:
            return
        for fid in clean_ids:
            db["files"].update_one(
                {"_id": fid, "user_id": user_id},
                {"$set": {"conversation_id": conversation_id}},
            )

    def get_user_file_doc(self, db: Any, user_id: str, file_id: str) -> Dict[str, Any]:
        cleaned = (file_id or "").strip()
        if not cleaned or "/" in cleaned:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid file identifier.",
            )
        doc = db["files"].find_one({"_id": cleaned, "user_id": user_id})
        if not doc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="File not found.",
            )
        return doc

    def get_user_files_by_ids(
        self, db: Any, user_id: str, file_ids: List[str]
    ) -> List[Dict[str, Any]]:
        if not file_ids:
            return []

        clean_ids: List[str] = []
        seen = set()
        for fid in file_ids:
            cleaned = (fid or "").strip()
            if not cleaned or "/" in cleaned:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid attachment id: {fid}",
                )
            if cleaned not in seen:
                seen.add(cleaned)
                clean_ids.append(cleaned)

        docs = list(
            db["files"].find({"_id": {"$in": clean_ids}, "user_id": user_id})
        )
        if len(docs) != len(clean_ids):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="One or more attachments were not found or do not belong to you.",
            )
        order_map = {fid: idx for idx, fid in enumerate(clean_ids)}
        docs.sort(key=lambda d: order_map.get(str(d["_id"]), 0))
        return docs

    def list_user_files(self, db: Any, user_id: str) -> List[Dict[str, Any]]:
        docs = db["files"].find({"user_id": user_id}).sort("created_at", -1).limit(50)
        return [self.serialize_file(d) for d in docs]

    def list_conversation_files(
        self, db: Any, user_id: str, conversation_id: str
    ) -> List[Dict[str, Any]]:
        docs = (
            db["files"]
            .find({"user_id": user_id, "conversation_id": conversation_id})
            .sort("created_at", 1)
            .limit(50)
        )
        return [self.serialize_file(d) for d in docs]

    def delete_file(self, db: Any, user_id: str, file_id: str) -> None:
        doc = self.get_user_file_doc(db, user_id, file_id)
        stored_path = doc.get("stored_path")
        if stored_path and os.path.exists(stored_path):
            os.remove(stored_path)
        db["files"].delete_one({"_id": str(doc["_id"]), "user_id": user_id})

    @staticmethod
    def serialize_file(doc: Dict[str, Any]) -> Dict[str, Any]:
        extracted = doc.get("extracted_text") or ""
        preview = (extracted[:240] + "...") if len(extracted) > 240 else extracted
        return {
            "id": str(doc["_id"]),
            "filename": doc["filename"],
            "content_type": doc["content_type"],
            "size_bytes": doc["size_bytes"],
            "file_category": doc["file_category"],
            "processing_status": doc.get("processing_status", "ready"),
            "conversation_id": doc.get("conversation_id"),
            "extracted_preview": preview or None,
            "created_at": doc["created_at"],
        }


file_service = FileService()
