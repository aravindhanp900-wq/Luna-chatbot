import type { LanguageCode, SystemActionName } from "@/types/index";

export type VoiceCommandAction =
  | "new_chat"
  | "clear_chat"
  | "regenerate"
  | "repeat_last"
  | "stop"
  | "mute"
  | "unmute"
  | "switch_language"
  | "enable_voice_loop"
  | "disable_voice_loop"
  | "open_profile"
  | "close_profile"
  | "test_voice"
  | "grant_system_access"
  | "revoke_system_access"
  | "help";

export type ParsedVoiceIntent =
  | {
      type: "wake_only";
      hasWakeWord: true;
      raw: string;
    }
  | {
      type: "command";
      action: VoiceCommandAction;
      language?: LanguageCode;
      hasWakeWord: boolean;
      raw: string;
    }
  | {
      type: "system";
      systemAction: SystemActionName;
      target?: string;
      label: string;
      requiresConfirmation?: boolean;
      hasWakeWord: boolean;
      raw: string;
    }
  | {
      type: "query";
      text: string;
      hasWakeWord: boolean;
      raw: string;
    };

const WAKE_WORD_PREFIX_RE =
  /^(?:(?:hey|ok|okay|hi|hello)\s+)?(?:l\.?u\.?n\.?a\.?|லூனா)(?:[\s,.:!?-]+|$)/i;

const POLITE_PREFIX_RE = /^(?:please|kindly|can you|could you|luna)\s+/i;

const APP_KEYWORDS = new Set([
  "notepad",
  "note pad",
  "notes",
  "calculator",
  "calc",
  "paint",
  "mspaint",
  "explorer",
  "file explorer",
  "files",
  "my computer",
  "this pc",
  "task manager",
  "taskmgr",
  "settings",
  "system settings",
  "terminal",
  "windows terminal",
  "powershell",
  "cmd",
  "command prompt",
  "vscode",
  "vs code",
  "visual studio code",
  "code",
  "chrome",
  "google chrome",
  "edge",
  "microsoft edge",
  "browser",
  "நோட்பேட்",
  "கால்குலேட்டர்",
]);

const WEB_KEYWORDS = new Set([
  "youtube",
  "google",
  "gmail",
  "github",
  "whatsapp",
  "chatgpt",
  "wikipedia",
  "maps",
  "google maps",
  "calendar",
  "drive",
  "google drive",
]);

function normalizePhrase(input: string): string {
  return input
    .trim()
    .replace(/^\/cmd\s+/i, "")
    .replace(/[.!?।,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseVoiceCommand(transcript: string): ParsedVoiceIntent {
  const raw = transcript.trim();
  if (!raw) {
    return { type: "query", text: "", hasWakeWord: false, raw: "" };
  }

  let hasWakeWord = false;
  let body = raw.replace(/^\/cmd\s+/i, "").trim();

  const wakeMatch = body.match(WAKE_WORD_PREFIX_RE);
  if (wakeMatch) {
    hasWakeWord = true;
    body = body.slice(wakeMatch[0].length).trim();
  }

  if (hasWakeWord && !body) {
    return { type: "wake_only", hasWakeWord: true, raw };
  }

  const normalized = normalizePhrase(body)
    .replace(POLITE_PREFIX_RE, "")
    .trim()
    .toLowerCase();

  // Do not hijack informational questions like "how to open notepad in python"
  if (/^(what|why|how|when|where|who|explain|tell me about|write|create)\b/.test(normalized)) {
    return { type: "query", text: body, hasWakeWord, raw };
  }

  // 1. Built-in UI & Assistant control commands
  const matchers: Array<{
    pattern: RegExp;
    action: VoiceCommandAction;
    language?: LanguageCode;
  }> = [
    {
      pattern:
        /^(stop|stop listening|stop speaking|be quiet|quiet|shut up|cancel|நிறுத்து|அமைதி|போதும்)$/,
      action: "stop",
    },
    {
      pattern:
        /^(new chat|start a? ?new chat|create a? ?new chat|new session|new conversation|புதிய உரையாடல்|புதிய சாட்|புது சாட்)$/,
      action: "new_chat",
    },
    {
      pattern:
        /^(clear chat|clear this? ?chat|clear conversation|clear messages|delete messages|உரையாடலை அழி|சாட்டை அழி)$/,
      action: "clear_chat",
    },
    {
      pattern:
        /^(regenerate|regenerate response|retry|try again|மீண்டும் சொல்|மீண்டும் பதில் சொல்)$/,
      action: "regenerate",
    },
    {
      pattern:
        /^(repeat|repeat that|say that again|read last response|read again|மீண்டும் வாசி|திரும்ப சொல்லு)$/,
      action: "repeat_last",
    },
    {
      pattern:
        /^(mute|mute voice|mute audio|turn off voice|silence|ஒலியை நிறுத்து|மியூட்)$/,
      action: "mute",
    },
    {
      pattern:
        /^(unmute|unmute voice|turn on voice|enable audio|sound on|ஒலியை இயக்கு|அன்மியூட்)$/,
      action: "unmute",
    },
    {
      pattern:
        /^(switch to tamil|speak in tamil|speak tamil|tamil mode|change language to tamil|use tamil|தமிழ்|தமிழில் பேசு|தமிழ் மொழி)$/,
      action: "switch_language",
      language: "ta",
    },
    {
      pattern:
        /^(switch to english|speak in english|speak english|english mode|change language to english|use english|english|ஆங்கிலம்|ஆங்கிலத்தில் பேசு)$/,
      action: "switch_language",
      language: "en",
    },
    {
      pattern:
        /^(enable voice loop|start voice loop|start voice mode|hands ?free mode|auto mode|voice loop on|தொடர் குரல்)$/,
      action: "enable_voice_loop",
    },
    {
      pattern:
        /^(disable voice loop|stop voice loop|exit voice mode|manual mode|voice loop off)$/,
      action: "disable_voice_loop",
    },
    {
      pattern:
        /^(open profile|show profile|my profile|account settings|சுயவிவரம்|சுயவிவரம் திற)$/,
      action: "open_profile",
    },
    {
      pattern: /^(close profile|hide profile|exit profile|சுயவிவரம் மூடு)$/,
      action: "close_profile",
    },
    {
      pattern: /^(test voice|voice check|check voice|குரலைச் சோதி)$/,
      action: "test_voice",
    },
    {
      pattern:
        /^(grant system access|allow system access|enable system access|authorize system|கணினி அனுமதி வழங்கு)$/,
      action: "grant_system_access",
    },
    {
      pattern:
        /^(revoke system access|disable system access|lock system access|deny system access|கணினி அனுமதி நீக்கு)$/,
      action: "revoke_system_access",
    },
    {
      pattern:
        /^(voice commands|help commands|show commands|list voice commands|system commands|குரல் கட்டளைகள்|கட்டளைகள்)$/,
      action: "help",
    },
  ];

  for (const m of matchers) {
    if (m.pattern.test(normalized)) {
      return {
        type: "command",
        action: m.action,
        language: m.language,
        hasWakeWord,
        raw,
      };
    }
  }

  // 2. Host System Access commands (requires explicit permission in UI + backend)
  if (
    /^(system status|system info|system diagnostics|pc status|check system|check battery|battery status|check ram|ram status|check storage|disk space|cpu status|கணினி நிலை|பேட்டரி நிலை)$/.test(
      normalized
    )
  ) {
    return {
      type: "system",
      systemAction: "system_info",
      label: "Inspect Host System Telemetry (CPU, RAM, Disk, Battery)",
      hasWakeWord,
      raw,
    };
  }

  if (
    /^(take a? ?screenshot|capture screen|capture screenshot|screenshot|ஸ்கிரீன்ஷாட் எடு)$/.test(
      normalized
    )
  ) {
    return {
      type: "system",
      systemAction: "screenshot",
      label: "Capture Host Screen Screenshot",
      hasWakeWord,
      raw,
    };
  }

  if (
    /^(lock screen|lock the? ?screen|lock pc|lock computer|lock workstation|திரையைப் பூட்டு)$/.test(
      normalized
    )
  ) {
    return {
      type: "system",
      systemAction: "lock_screen",
      label: "Lock Workstation Screen",
      requiresConfirmation: true,
      hasWakeWord,
      raw,
    };
  }

  if (/^(volume up|increase volume|louder|system volume up|ஒலியை உயர்த்து)$/.test(normalized)) {
    return {
      type: "system",
      systemAction: "volume",
      target: "up",
      label: "Increase System Volume",
      hasWakeWord,
      raw,
    };
  }

  if (
    /^(volume down|decrease volume|lower volume|quieter|system volume down|ஒலியை குறை)$/.test(
      normalized
    )
  ) {
    return {
      type: "system",
      systemAction: "volume",
      target: "down",
      label: "Decrease System Volume",
      hasWakeWord,
      raw,
    };
  }

  if (/^(mute system|mute system volume|unmute system|unmute system volume|toggle system mute)$/.test(normalized)) {
    return {
      type: "system",
      systemAction: "volume",
      target: "toggle_mute",
      label: "Toggle System Audio Mute",
      hasWakeWord,
      raw,
    };
  }

  if (/^(play music|pause music|play pause|pause media|resume music)$/.test(normalized)) {
    return {
      type: "system",
      systemAction: "media",
      target: "play_pause",
      label: "Toggle System Media Playback",
      hasWakeWord,
      raw,
    };
  }

  if (/^(next song|next track|skip song|skip track)$/.test(normalized)) {
    return {
      type: "system",
      systemAction: "media",
      target: "next",
      label: "Next Media Track",
      hasWakeWord,
      raw,
    };
  }

  if (/^(previous song|previous track|prev track)$/.test(normalized)) {
    return {
      type: "system",
      systemAction: "media",
      target: "prev",
      label: "Previous Media Track",
      hasWakeWord,
      raw,
    };
  }

  const folderMatch = normalized.match(
    /^(?:list|show|check|open)\s+(?:my\s+)?(desktop|downloads|documents|workspace)(?:\s+(?:files|folder))?$/
  );
  if (folderMatch) {
    const folder = folderMatch[1];
    return {
      type: "system",
      systemAction: "list_files",
      target: folder,
      label: `List files in ${folder.toUpperCase()}`,
      hasWakeWord,
      raw,
    };
  }

  // Search Google / YouTube
  const searchMatch = body.match(/^(?:search|look up)\s+(google|youtube)\s+(?:for\s+)?(.+)$/i);
  if (searchMatch) {
    const engine = searchMatch[1].toLowerCase();
    const query = searchMatch[2].trim();
    return {
      type: "system",
      systemAction: "open_url",
      target: `search_${engine}:${query}`,
      label: `Search ${engine === "youtube" ? "YouTube" : "Google"} for "${query}"`,
      hasWakeWord,
      raw,
    };
  }

  // Open Tamil app patterns e.g. "கால்குலேட்டர் திற" / "நோட்பேட் திற"
  const tamilOpenMatch = body.match(/^(நோட்பேட்|கால்குலேட்டர்)\s+திற$/i);
  if (tamilOpenMatch) {
    const app = tamilOpenMatch[1];
    return {
      type: "system",
      systemAction: "open_app",
      target: app,
      label: `Launch ${app} on host`,
      hasWakeWord,
      raw,
    };
  }

  // Open / Launch App or Website
  const openMatch = normalized.match(/^(?:open|launch|start)\s+(.+)$/);
  if (openMatch) {
    const candidate = openMatch[1].trim();
    if (APP_KEYWORDS.has(candidate)) {
      return {
        type: "system",
        systemAction: "open_app",
        target: candidate,
        label: `Open "${candidate}" on this system`,
        hasWakeWord,
        raw,
      };
    }
    if (WEB_KEYWORDS.has(candidate) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(candidate)) {
      return {
        type: "system",
        systemAction: "open_url",
        target: candidate,
        label: `Open "${candidate}" in system browser`,
        hasWakeWord,
        raw,
      };
    }
  }

  return {
    type: "query",
    text: body,
    hasWakeWord,
    raw,
  };
}

export const VOICE_COMMAND_EXAMPLES: Record<
  LanguageCode,
  Array<{ cmd: string; desc: string }>
> = {
  en: [
    { cmd: '"Hey LUNA, <your question>"', desc: "Wake & ask anything hands-free" },
    { cmd: '"System status" / "Take screenshot"', desc: "Host telemetry or capture screen" },
    { cmd: '"Open notepad" / "Open calculator"', desc: "Launch safe local applications" },
    { cmd: '"Open youtube" / "Search google for AI"', desc: "Open sites in host browser" },
    { cmd: '"Volume up" / "Show desktop files"', desc: "Control system volume & folders" },
    { cmd: '"Switch to Tamil" / "New chat" / "Stop"', desc: "Control language, chat & voice" },
  ],
  ta: [
    { cmd: '"லூனா, <உங்கள் கேள்வி>"', desc: "கேள்வி கேட்க / உரையாட" },
    { cmd: '"கணினி நிலை" / "ஸ்கிரீன்ஷாட் எடு"', desc: "கணினி தகவல் / திரைப் படம்" },
    { cmd: '"நோட்பேட் திற" / "கால்குலேட்டர் திற"', desc: "கணினி செயலிகளைத் திறக்க" },
    { cmd: '"ஒலியை உயர்த்து" / "ஒலியை குறை"', desc: "கணினி ஒலியைக் கட்டுப்படுத்த" },
    { cmd: '"புதிய உரையாடல்" / "தமிழில் பேசு"', desc: "மொழி & உரையாடல் கட்டளைகள்" },
  ],
};
