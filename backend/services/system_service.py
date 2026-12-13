import ctypes
import io
import os
import platform
import shutil
import socket
import subprocess
import time
import urllib.parse
import webbrowser
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import ImageGrab

from models.schemas import (
    LanguageCode,
    SystemCapabilitiesResponse,
    SystemExecuteRequest,
    SystemExecuteResponse,
    UploadedFileResponse,
)
from services.file_service import file_service

PROJECT_ROOT = Path(__file__).resolve().parents[2]
USER_HOME = Path.home()

ALLOWED_FOLDER_MAP: Dict[str, Path] = {
    "desktop": USER_HOME / "Desktop",
    "documents": USER_HOME / "Documents",
    "downloads": USER_HOME / "Downloads",
    "workspace": PROJECT_ROOT,
    "home": USER_HOME,
}

# Friendly aliases -> canonical app key
APP_ALIASES: Dict[str, str] = {
    "notepad": "notepad",
    "note pad": "notepad",
    "notes": "notepad",
    "நோட்பேட்": "notepad",
    "calculator": "calculator",
    "calc": "calculator",
    "கால்குலேட்டர்": "calculator",
    "paint": "paint",
    "mspaint": "paint",
    "explorer": "explorer",
    "file explorer": "explorer",
    "files": "explorer",
    "my computer": "explorer",
    "this pc": "explorer",
    "task manager": "task_manager",
    "taskmgr": "task_manager",
    "settings": "settings",
    "system settings": "settings",
    "terminal": "terminal",
    "windows terminal": "terminal",
    "powershell": "powershell",
    "cmd": "cmd",
    "command prompt": "cmd",
    "vscode": "vscode",
    "vs code": "vscode",
    "visual studio code": "vscode",
    "code": "vscode",
    "chrome": "chrome",
    "google chrome": "chrome",
    "edge": "edge",
    "microsoft edge": "edge",
    "browser": "edge",
}

WEB_SHORTCUTS: Dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "github": "https://github.com",
    "whatsapp": "https://web.whatsapp.com",
    "chatgpt": "https://chatgpt.com",
    "wikipedia": "https://www.wikipedia.org",
    "maps": "https://maps.google.com",
    "google maps": "https://maps.google.com",
    "calendar": "https://calendar.google.com",
    "drive": "https://drive.google.com",
    "google drive": "https://drive.google.com",
}

_VK_VOLUME_MUTE = 0xAD
_VK_VOLUME_DOWN = 0xAE
_VK_VOLUME_UP = 0xAF
_VK_MEDIA_NEXT_TRACK = 0xB0
_VK_MEDIA_PREV_TRACK = 0xB1
_VK_MEDIA_PLAY_PAUSE = 0xB3


class _MemoryStatusEx(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


class _SystemPowerStatus(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", ctypes.c_byte),
        ("BatteryFlag", ctypes.c_byte),
        ("BatteryLifePercent", ctypes.c_byte),
        ("SystemStatusFlag", ctypes.c_byte),
        ("BatteryLifeTime", ctypes.c_ulong),
        ("BatteryFullLifeTime", ctypes.c_ulong),
    ]


def _get_windows_memory() -> Tuple[Optional[float], Optional[float], Optional[int]]:
    if os.name != "nt":
        return None, None, None
    stat = _MemoryStatusEx()
    stat.dwLength = ctypes.sizeof(_MemoryStatusEx)
    if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
        total_gb = round(stat.ullTotalPhys / (1024**3), 2)
        used_gb = round((stat.ullTotalPhys - stat.ullAvailPhys) / (1024**3), 2)
        return total_gb, used_gb, int(stat.dwMemoryLoad)
    return None, None, None


def _get_windows_battery() -> Tuple[Optional[int], Optional[bool]]:
    if os.name != "nt":
        return None, None
    power = _SystemPowerStatus()
    if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(power)):
        pct = None if power.BatteryLifePercent == 255 else int(power.BatteryLifePercent)
        plugged = None if power.ACLineStatus == 255 else (power.ACLineStatus == 1)
        return pct, plugged
    return None, None


def _send_windows_vk(vk_code: int, presses: int = 1) -> None:
    if os.name != "nt":
        raise RuntimeError("System media/volume key control is supported on Windows hosts.")
    for _ in range(presses):
        ctypes.windll.user32.keybd_event(vk_code, 0, 0, 0)
        ctypes.windll.user32.keybd_event(vk_code, 0, 2, 0)
        time.sleep(0.03)


def _resolve_windows_app_command(canonical: str) -> Tuple[Optional[List[str]], Optional[str]]:
    """Return (argv_list, uri_to_open) strictly from the safe allowlist."""
    if canonical == "settings":
        return None, "ms-settings:"

    direct_binaries: Dict[str, str] = {
        "notepad": "notepad.exe",
        "calculator": "calc.exe",
        "paint": "mspaint.exe",
        "explorer": "explorer.exe",
        "task_manager": "taskmgr.exe",
        "cmd": "cmd.exe",
        "powershell": "powershell.exe",
    }
    if canonical in direct_binaries:
        return [direct_binaries[canonical]], None

    if canonical == "terminal":
        wt = shutil.which("wt.exe")
        return [wt] if wt else ["powershell.exe"], None

    if canonical == "vscode":
        code_bin = shutil.which("code") or shutil.which("code.cmd")
        if code_bin:
            return [code_bin], None
        local_code = Path.home() / "AppData/Local/Programs/Microsoft VS Code/Code.exe"
        if local_code.exists():
            return [str(local_code)], None
        return None, None

    if canonical == "chrome":
        candidates = [
            shutil.which("chrome"),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ]
        for c in candidates:
            if c and Path(c).exists():
                return [c], None
        return None, None

    if canonical == "edge":
        candidates = [
            shutil.which("msedge"),
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ]
        for c in candidates:
            if c and Path(c).exists():
                return [c], None
        return None, "microsoft-edge:"

    return None, None


class SystemService:
    """Permission-gated local system access service for the host running LUNA."""

    def __init__(self) -> None:
        self._cached_capabilities: Optional[SystemCapabilitiesResponse] = None

    def get_capabilities(self) -> SystemCapabilitiesResponse:
        if self._cached_capabilities is not None:
            return self._cached_capabilities
        self._cached_capabilities = SystemCapabilitiesResponse(
            os_name=f"{platform.system()} {platform.release()}".strip(),
            hostname=socket.gethostname(),
            supported_actions=[
                "system_info",
                "open_app",
                "open_url",
                "volume",
                "media",
                "list_files",
                "screenshot",
                "lock_screen",
            ],
            allowed_apps=sorted(set(APP_ALIASES.values())),
            allowed_folders=sorted(ALLOWED_FOLDER_MAP.keys()),
            requires_permission=True,
        )
        return self._cached_capabilities

    def collect_system_info(self) -> Dict[str, Any]:
        total_ram, used_ram, ram_pct = _get_windows_memory()
        battery_pct, plugged = _get_windows_battery()
        disk = shutil.disk_usage(str(PROJECT_ROOT))
        return {
            "os": f"{platform.system()} {platform.release()}",
            "hostname": socket.gethostname(),
            "architecture": platform.machine(),
            "python_version": platform.python_version(),
            "cpu_cores": os.cpu_count() or 1,
            "memory_total_gb": total_ram,
            "memory_used_gb": used_ram,
            "memory_percent": ram_pct,
            "disk_total_gb": round(disk.total / (1024**3), 2),
            "disk_free_gb": round(disk.free / (1024**3), 2),
            "battery_percent": battery_pct,
            "battery_plugged": plugged,
            "local_time": datetime.now().strftime("%Y-%m-%d %I:%M:%S %p"),
            "workspace_dir": str(PROJECT_ROOT),
        }

    def execute_command(
        self,
        req: SystemExecuteRequest,
        db: Any,
        user_id: str,
    ) -> SystemExecuteResponse:
        lang: LanguageCode = req.language

        if not req.permission_granted:
            return SystemExecuteResponse(
                status="permission_required",
                action=req.action,
                summary="System access permission is required before LUNA can interact with this host.",
                spoken_summary=(
                    "இந்தக் கணினியை அணுக உங்கள் அனுமதி தேவைப்படுகிறது."
                    if lang == "ta"
                    else "Your permission is required before I can access this system, Sir."
                ),
                details={"target": req.target or ""},
            )

        if req.action == "lock_screen" and not req.confirmed:
            return SystemExecuteResponse(
                status="confirmation_required",
                action=req.action,
                summary="Explicit confirmation is required to lock the screen.",
                spoken_summary=(
                    "கணினி திரையைப் பூட்ட உறுதிப்படுத்தவும்."
                    if lang == "ta"
                    else "Please confirm that you want me to lock your workstation screen."
                ),
                details={"target": "lock_screen"},
            )

        target_raw = (req.target or "").strip()

        if req.action == "system_info":
            info = self.collect_system_info()
            ram_str = (
                f"{info['memory_used_gb']}/{info['memory_total_gb']} GB ({info['memory_percent']}%)"
                if info["memory_total_gb"] is not None
                else "N/A"
            )
            bat_str = (
                f"{info['battery_percent']}% ({'Charging' if info['battery_plugged'] else 'Battery'})"
                if info["battery_percent"] is not None
                else "AC Power"
            )
            summary = (
                f"Host `{info['hostname']}` ({info['os']}) · CPU: {info['cpu_cores']} cores · "
                f"RAM: {ram_str} · Disk Free: {info['disk_free_gb']} GB · Battery: {bat_str}"
            )
            spoken = (
                f"கணினி {info['hostname']} தயார் நிலையில் உள்ளது. ரேம் பயன்பாடு {info['memory_percent'] or 'தெரியவில்லை'} சதவீதம், பேட்டரி {info['battery_percent'] if info['battery_percent'] is not None else 'மின் இணைப்பில்'} உள்ளது."
                if lang == "ta"
                else f"System {info['hostname']} on {info['os']} is online. Memory usage is {info['memory_percent']} percent, disk free is {info['disk_free_gb']} gigabytes, and battery is {bat_str}."
            )
            return SystemExecuteResponse(
                status="executed",
                action="system_info",
                summary=summary,
                spoken_summary=spoken,
                details=info,
            )

        if req.action == "open_app":
            key = APP_ALIASES.get(target_raw.lower())
            if not key:
                return SystemExecuteResponse(
                    status="blocked",
                    action="open_app",
                    summary=f"App '{target_raw}' is not in the approved safe applications list.",
                    spoken_summary=(
                        f"'{target_raw}' செயலி அனுமதிக்கப்பட்ட பட்டியலில் இல்லை."
                        if lang == "ta"
                        else f"Application {target_raw} is not in the approved safe launch list."
                    ),
                    details={"allowed_apps": sorted(set(APP_ALIASES.values()))},
                )

            if os.name == "nt":
                argv, uri = _resolve_windows_app_command(key)
                if uri:
                    os.startfile(uri)  # type: ignore[attr-defined]
                elif argv:
                    subprocess.Popen(
                        argv,
                        shell=False,
                        creationflags=getattr(subprocess, "DETACHED_PROCESS", 0)
                        | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
                    )
                else:
                    return SystemExecuteResponse(
                        status="blocked",
                        action="open_app",
                        summary=f"'{key}' was not found on this Windows system.",
                        spoken_summary=f"Could not locate {key} on this system.",
                    )
            else:
                bin_path = shutil.which(key)
                if not bin_path:
                    return SystemExecuteResponse(
                        status="blocked",
                        action="open_app",
                        summary=f"Application '{key}' is not installed on this host.",
                        spoken_summary=f"Could not locate {key} on this system.",
                    )
                subprocess.Popen([bin_path], shell=False)

            return SystemExecuteResponse(
                status="executed",
                action="open_app",
                summary=f"Launched **{key}** on host `{socket.gethostname()}`.",
                spoken_summary=(
                    f"{key} செயலி திறக்கப்பட்டது."
                    if lang == "ta"
                    else f"Launching {key} on your system, Sir."
                ),
                details={"app": key},
            )

        if req.action == "open_url":
            lower = target_raw.lower()
            url: Optional[str] = None
            if lower.startswith("search_google:"):
                q = target_raw.split(":", 1)[1].strip()
                url = f"https://www.google.com/search?q={urllib.parse.quote_plus(q)}"
            elif lower.startswith("search_youtube:"):
                q = target_raw.split(":", 1)[1].strip()
                url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(q)}"
            elif lower in WEB_SHORTCUTS:
                url = WEB_SHORTCUTS[lower]
            else:
                candidate = target_raw if "://" in target_raw else f"https://{target_raw}"
                parsed = urllib.parse.urlparse(candidate)
                if parsed.scheme in {"http", "https"} and "." in (parsed.netloc or ""):
                    url = candidate

            if not url:
                return SystemExecuteResponse(
                    status="blocked",
                    action="open_url",
                    summary=f"Invalid or unsupported web target '{target_raw}'.",
                    spoken_summary="That website address is invalid or unsupported.",
                )

            webbrowser.open(url, new=2)
            return SystemExecuteResponse(
                status="executed",
                action="open_url",
                summary=f"Opened [{url}]({url}) in your system browser.",
                spoken_summary=(
                    "உலாவியில் வலைப்பக்கம் திறக்கப்பட்டது."
                    if lang == "ta"
                    else f"Opening {target_raw.replace('search_google:', 'Google search for ').replace('search_youtube:', 'YouTube search for ')} in your browser."
                ),
                details={"url": url},
            )

        if req.action == "volume":
            cmd = target_raw.lower()
            if cmd in {"up", "increase", "louder"}:
                _send_windows_vk(_VK_VOLUME_UP, presses=4)
                msg_en, msg_ta = "Increased system volume.", "கணினி ஒலி உயர்த்தப்பட்டது."
            elif cmd in {"down", "decrease", "quieter", "lower"}:
                _send_windows_vk(_VK_VOLUME_DOWN, presses=4)
                msg_en, msg_ta = "Decreased system volume.", "கணினி ஒலி குறைக்கப்பட்டது."
            elif cmd in {"mute", "unmute", "toggle_mute"}:
                _send_windows_vk(_VK_VOLUME_MUTE, presses=1)
                msg_en, msg_ta = "Toggled system audio mute.", "கணினி ஒலி நிலை மாற்றப்பட்டது."
            else:
                return SystemExecuteResponse(
                    status="blocked",
                    action="volume",
                    summary=f"Unsupported volume command '{target_raw}'.",
                    spoken_summary="Unsupported volume command.",
                )
            return SystemExecuteResponse(
                status="executed",
                action="volume",
                summary=msg_en,
                spoken_summary=msg_ta if lang == "ta" else msg_en,
                details={"command": cmd},
            )

        if req.action == "media":
            cmd = target_raw.lower()
            if cmd in {"play_pause", "play", "pause", "toggle"}:
                _send_windows_vk(_VK_MEDIA_PLAY_PAUSE, presses=1)
                msg_en, msg_ta = "Toggled media playback.", "மீடியா இயக்கம் மாற்றப்பட்டது."
            elif cmd in {"next", "skip"}:
                _send_windows_vk(_VK_MEDIA_NEXT_TRACK, presses=1)
                msg_en, msg_ta = "Skipped to next media track.", "அடுத்த பாடலுக்கு மாற்றப்பட்டது."
            elif cmd in {"prev", "previous", "back"}:
                _send_windows_vk(_VK_MEDIA_PREV_TRACK, presses=1)
                msg_en, msg_ta = "Returned to previous media track.", "முந்தைய பாடலுக்கு மாற்றப்பட்டது."
            else:
                return SystemExecuteResponse(
                    status="blocked",
                    action="media",
                    summary=f"Unsupported media command '{target_raw}'.",
                    spoken_summary="Unsupported media command.",
                )
            return SystemExecuteResponse(
                status="executed",
                action="media",
                summary=msg_en,
                spoken_summary=msg_ta if lang == "ta" else msg_en,
                details={"command": cmd},
            )

        if req.action == "list_files":
            folder_key = (target_raw or "desktop").lower()
            base_path = ALLOWED_FOLDER_MAP.get(folder_key)
            if not base_path or not base_path.exists():
                return SystemExecuteResponse(
                    status="blocked",
                    action="list_files",
                    summary=f"Folder '{folder_key}' is not available.",
                    spoken_summary=f"Folder {folder_key} is not available on this host.",
                    details={"allowed_folders": sorted(ALLOWED_FOLDER_MAP.keys())},
                )
            entries = sorted(
                base_path.iterdir(),
                key=lambda p: (not p.is_dir(), p.name.lower()),
            )[:25]
            items = [
                {
                    "name": p.name,
                    "type": "folder" if p.is_dir() else "file",
                    "size_bytes": None if p.is_dir() else p.stat().st_size,
                }
                for p in entries
            ]
            preview_lines = "\n".join(
                f"- {'📁' if it['type'] == 'folder' else '📄'} `{it['name']}`"
                for it in items[:15]
            )
            summary = f"**{folder_key.title()}** (`{base_path}`) — {len(items)} items shown:\n{preview_lines}"
            spoken = (
                f"{folder_key} கோப்புறையில் {len(items)} உருப்படிகள் உள்ளன."
                if lang == "ta"
                else f"Found {len(items)} items in your {folder_key} folder, Sir."
            )
            return SystemExecuteResponse(
                status="executed",
                action="list_files",
                summary=summary,
                spoken_summary=spoken,
                details={"folder": folder_key, "path": str(base_path), "items": items},
            )

        if req.action == "screenshot":
            img = ImageGrab.grab(all_screens=False)
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            png_bytes = buf.getvalue()
            stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            saved = file_service.save_generated_bytes(
                db=db,
                user_id=user_id,
                filename=f"luna_screen_{stamp}.png",
                content=png_bytes,
                content_type="image/png",
                category="image",
            )
            attached = UploadedFileResponse(**saved)
            return SystemExecuteResponse(
                status="executed",
                action="screenshot",
                summary=f"Captured host screen as `{attached.filename}` and attached it to your chat dock so you can ask LUNA about it.",
                spoken_summary=(
                    "திரைப்படம் எடுக்கப்பட்டு உரையாடலில் இணைக்கப்பட்டது."
                    if lang == "ta"
                    else "Screen captured and attached to your chat dock, Sir."
                ),
                details={"width": img.width, "height": img.height, "file_id": attached.id},
                attached_file=attached,
            )

        if req.action == "lock_screen":
            if os.name != "nt":
                return SystemExecuteResponse(
                    status="blocked",
                    action="lock_screen",
                    summary="Screen lock command is supported on Windows hosts.",
                    spoken_summary="Screen lock is only supported on Windows hosts.",
                )
            ctypes.windll.user32.LockWorkStation()
            return SystemExecuteResponse(
                status="executed",
                action="lock_screen",
                summary="Workstation screen locked securely.",
                spoken_summary=(
                    "கணினி திரை பூட்டப்பட்டது."
                    if lang == "ta"
                    else "Locking workstation now, Sir."
                ),
            )

        return SystemExecuteResponse(
            status="blocked",
            action=req.action,
            summary=f"Unsupported action: {req.action}",
            spoken_summary="Unsupported system action.",
        )


system_service = SystemService()
