import { getStoredToken } from "@/services/api";
import type { LanguageCode } from "@/types/index";

export interface GeminiLiveCallbacks {
  onReady?: (model: string) => void;
  onAudioChunk?: (base64Pcm: string, mimeType: string) => void;
  onTextChunk?: (text: string) => void;
  onTurnComplete?: () => void;
  onError?: (detail: string) => void;
  onClose?: () => void;
}

/**
 * Gemini Live API WebSocket transport abstraction.
 * Connects to FastAPI `/api/voice/live` for real-time full-duplex audio streaming
 * when Gemini Live mode is activated.
 */
export class VoiceLiveTransport {
  private ws: WebSocket | null = null;
  private callbacks: GeminiLiveCallbacks;

  constructor(callbacks: GeminiLiveCallbacks) {
    this.callbacks = callbacks;
  }

  connect(language: LanguageCode): void {
    const token = getStoredToken();
    if (!token) {
      this.callbacks.onError?.("Authentication required for Gemini Live voice.");
      return;
    }

    const rawWsBase =
      import.meta.env.VITE_WS_BASE_URL ||
      `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${
        window.location.host
      }/api`;
    const wsBase = rawWsBase.replace("://localhost:8000", "://127.0.0.1:8000");
    const url = `${wsBase}/voice/live?token=${encodeURIComponent(
      token
    )}&language=${encodeURIComponent(language)}`;

    this.ws = new WebSocket(url);

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "ready") {
          this.callbacks.onReady?.(msg.model);
        } else if (msg.type === "audio") {
          this.callbacks.onAudioChunk?.(msg.data, msg.mime_type);
        } else if (msg.type === "text") {
          this.callbacks.onTextChunk?.(msg.text);
        } else if (msg.type === "turn_complete") {
          this.callbacks.onTurnComplete?.();
        } else if (msg.type === "error") {
          this.callbacks.onError?.(msg.detail || "Gemini Live connection error.");
        }
      } catch {
        // Ignore malformed frame
      }
    };

    this.ws.onerror = () => {
      this.callbacks.onError?.("Unable to open Gemini Live WebSocket.");
    };

    this.ws.onclose = () => {
      this.callbacks.onClose?.();
      this.ws = null;
    };
  }

  sendAudioPcm(base64Pcm: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: "audio",
          data: base64Pcm,
          mime_type: "audio/pcm;rate=16000",
        })
      );
    }
  }

  sendText(text: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "text", text }));
    }
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
