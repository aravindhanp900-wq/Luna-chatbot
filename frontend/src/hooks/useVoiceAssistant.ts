import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { voiceApi } from "@/services/api";
import type { LanguageCode, VoiceLanguageProfile, VoiceOption } from "@/types/index";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: Event & { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function cleanTextForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " Code block omitted for speech. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/gm, " ")
    .replace(/\$\$([\s\S]*?)\$\$/g, " $1 ")
    .replace(/\$([^$\n]+)\$/g, " $1 ")
    .replace(/([A-Za-z0-9])-([\u0B80-\u0BFF])/g, "$1 $2")
    .replace(/^\s*[-*•+]\s+/gm, "")
    .replace(/\s+[-–—]\s+/g, ", ")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/[#*_~>•⚠️🛡️]+/g, " ")
    .replace(/([.!?।:;])\s*\n+/g, "$1 ")
    .replace(/\n+/g, ". ")
    .replace(/([.!?;:])\s*\./g, "$1")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSpeechSentences(text: string): string[] {
  const parts = text.match(/[^.!?।]+[.!?।]*\s*/g) || [text];
  const chunks: string[] = [];
  let current = "";
  for (const part of parts) {
    if ((current + part).length > 420 && current.trim()) {
      chunks.push(current.trim());
      current = part;
    } else {
      current += part;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

const DEFAULT_BINS = Array.from({ length: 24 }, () => 0.08);

export const LUNA_FIXED_VOICE_ID = "en-US-EmmaMultilingualNeural";
export const LUNA_FIXED_VOICE_NAME = "LUNA Premium Female Voice";

const FALLBACK_NEURAL_VOICES: VoiceOption[] = [
  {
    id: LUNA_FIXED_VOICE_ID,
    name: LUNA_FIXED_VOICE_NAME,
    language: "en",
    locale: "en-US",
    gender: "Female",
    provider: "neural",
  },
];

const MALE_VOICE_NAME_RE =
  /\b(male|brian|andrew|ryan|prabhat|valluvar|david|mark|daniel|guy|eric|roger|steffan|christopher|thomas|george)\b/i;

export type VoiceListenMode = "direct" | "wake";

export interface UseVoiceAssistantOptions {
  language: LanguageCode;
  isBusy?: boolean;
  languageProfiles?: VoiceLanguageProfile[];
  neuralVoices?: VoiceOption[];
  onFinalTranscript: (transcript: string, mode: VoiceListenMode) => void;
}

export function useVoiceAssistant({
  language,
  isBusy = false,
  languageProfiles,
  neuralVoices,
  onFinalTranscript,
}: UseVoiceAssistantOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [voiceConversationMode, setVoiceConversationModeState] = useState(false);
  const [wakeWordEnabled, setWakeWordEnabledState] = useState(false);
  const [listenMode, setListenMode] = useState<VoiceListenMode>("direct");
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [audioLevel, setAudioLevel] = useState(0);
  const [waveformBins, setWaveformBins] = useState<number[]>(DEFAULT_BINS);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [isTestingVoice, setIsTestingVoice] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const speakAnimRef = useRef<number | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const bufferSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const speakTokenRef = useRef<number>(0);
  const restartTimerRef = useRef<number | null>(null);
  const manualPauseRef = useRef<boolean>(false);
  const wakeFollowUpRef = useRef<boolean>(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const startingMicRef = useRef<boolean>(false);
  const discardRecordingRef = useRef<boolean>(false);
  const transcribeAbortCtrlRef = useRef<AbortController | null>(null);
  const autoSttLangRef = useRef<"en-IN" | "ta-IN">("en-IN");

  // Ordered sentence-level streaming TTS queue
  const speechQueueRef = useRef<
    Array<{
      cleanText: string;
      targetLang: LanguageCode;
      blobPromise: Promise<Blob | null>;
    }>
  >([]);
  const speechStreamBufRef = useRef<string>("");
  const speechStreamActiveRef = useRef<boolean>(false);
  const speechStreamLangRef = useRef<LanguageCode>(language);
  const speechStreamChunkCountRef = useRef<number>(0);
  const speechWorkerRunningRef = useRef<boolean>(false);
  const speechAbortCtrlRef = useRef<AbortController | null>(null);
  const speakResolverRef = useRef<(() => void) | null>(null);

  const onFinalRef = useRef(onFinalTranscript);
  const voiceModeRef = useRef(voiceConversationMode);
  const wakeWordRef = useRef(wakeWordEnabled);
  const mutedRef = useRef(isMuted);
  const isSpeakingRef = useRef(isSpeaking);
  const isBusyRef = useRef(isBusy);
  const isListeningRef = useRef(isListening);

  onFinalRef.current = onFinalTranscript;
  voiceModeRef.current = voiceConversationMode;
  wakeWordRef.current = wakeWordEnabled;
  mutedRef.current = isMuted;
  isSpeakingRef.current = isSpeaking;
  isBusyRef.current = isBusy;
  isListeningRef.current = isListening;

  const mediaRecorderSupported =
    typeof window !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";
  const sttSupported = Boolean(getSpeechRecognitionCtor()) || mediaRecorderSupported;
  const ttsSupported = typeof window !== "undefined" && "speechSynthesis" in window;

  const notifyConversationLanguage = useCallback((langSignal: "en" | "ta") => {
    autoSttLangRef.current = langSignal === "ta" ? "ta-IN" : "en-IN";
  }, []);

  const fixedVoice = useMemo(
    () => (neuralVoices && neuralVoices.length > 0 ? neuralVoices[0] : FALLBACK_NEURAL_VOICES[0]),
    [neuralVoices]
  );
  const selectedVoiceId = fixedVoice.id;

  useEffect(() => {
    if (!ttsSupported) return;
    const loadVoices = () => {
      setVoices(window.speechSynthesis.getVoices());
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
    };
  }, [ttsSupported]);

  const stopAudioMeter = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
    setWaveformBins(DEFAULT_BINS);
  }, []);

  const startAudioMeter = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let lastPush = 0;
      const tick = (ts: number) => {
        if (ts - lastPush >= 50) {
          lastPush = ts;
          analyser.getByteFrequencyData(dataArray);
          const bins: number[] = [];
          let sum = 0;
          const step = Math.max(1, Math.floor(dataArray.length / 24));
          for (let i = 0; i < 24; i++) {
            const val = (dataArray[Math.min(i * step, dataArray.length - 1)] || 0) / 255;
            bins.push(Math.max(0.08, val));
            sum += val;
          }
          setWaveformBins(bins);
          setAudioLevel(Math.min(1, (sum / 24) * 1.8));
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      let lastPush = 0;
      const tickFallback = (ts: number) => {
        if (ts - lastPush >= 50) {
          lastPush = ts;
          const t = ts * 0.005;
          setWaveformBins(
            Array.from({ length: 24 }, (_, idx) =>
              Math.max(0.12, 0.25 + 0.25 * Math.sin(t + idx * 0.45))
            )
          );
          setAudioLevel(0.32 + 0.15 * Math.sin(t));
        }
        rafRef.current = requestAnimationFrame(tickFallback);
      };
      rafRef.current = requestAnimationFrame(tickFallback);
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speakTokenRef.current += 1;
    speechStreamActiveRef.current = false;
    speechStreamBufRef.current = "";
    speechQueueRef.current = [];
    speechWorkerRunningRef.current = false;
    if (speechAbortCtrlRef.current) {
      speechAbortCtrlRef.current.abort();
      speechAbortCtrlRef.current = null;
    }
    if (speakResolverRef.current) {
      speakResolverRef.current();
      speakResolverRef.current = null;
    }
    if (speakAnimRef.current !== null) {
      cancelAnimationFrame(speakAnimRef.current);
      speakAnimRef.current = null;
    }
    if (bufferSourceRef.current) {
      try {
        bufferSourceRef.current.stop();
        bufferSourceRef.current.disconnect();
      } catch {
        // ignore already-stopped source
      }
      bufferSourceRef.current = null;
    }
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.src = "";
      } catch {
        // ignore
      }
      audioElRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (audioCtxRef.current && !isListeningRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (ttsSupported) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
    setIsTestingVoice(false);
    setAudioLevel(0);
    setWaveformBins(DEFAULT_BINS);
  }, [ttsSupported]);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const stopListening = useCallback(
    (pauseHandsFree = true, discardAudio = false) => {
      clearRestartTimer();
      startingMicRef.current = false;
      discardRecordingRef.current = discardAudio;
      if (pauseHandsFree) {
        manualPauseRef.current = true;
      }
      if (discardAudio && transcribeAbortCtrlRef.current) {
        transcribeAbortCtrlRef.current.abort();
        transcribeAbortCtrlRef.current = null;
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      } else {
        stopAudioMeter();
      }
      setIsListening(false);
    },
    [clearRestartTimer, stopAudioMeter]
  );

  const startSmartAudioCapture = useCallback(
    async (activeMode: VoiceListenMode) => {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        setVoiceError("Microphone recording is unavailable in this browser.");
        return;
      }
      if (startingMicRef.current || mediaRecorderRef.current) {
        return;
      }
      startingMicRef.current = true;
      discardRecordingRef.current = false;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        // Cancel cleanly if stopListening was pressed while waiting for mic permission
        if (manualPauseRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;
        recordedChunksRef.current = [];
        const recorder = new MediaRecorder(stream);
        mediaRecorderRef.current = recorder;

        let hadSpeechActivity = false;

        recorder.ondataavailable = (evt) => {
          if (evt.data && evt.data.size > 0) {
            recordedChunksRef.current.push(evt.data);
          }
        };

        recorder.onstop = () => {
          stopAudioMeter();
          setIsListening(false);
          mediaRecorderRef.current = null;
          const chunks = recordedChunksRef.current;
          recordedChunksRef.current = [];
          const shouldDiscard = discardRecordingRef.current;
          discardRecordingRef.current = false;
          if (shouldDiscard || !chunks.length) return;

          const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          if (blob.size < 450) {
            if (!hadSpeechActivity && activeMode === "direct") {
              setVoiceError(
                language === "ta"
                  ? "குரல் கேட்கவில்லை. மைக் பட்டனை அழுத்தி தெளிவாகப் பேசுங்கள்."
                  : "No speech detected. Tap Voice Command and speak clearly."
              );
            }
            return;
          }

          if (transcribeAbortCtrlRef.current) {
            transcribeAbortCtrlRef.current.abort();
          }
          const ctrl = new AbortController();
          transcribeAbortCtrlRef.current = ctrl;

          setIsTranscribing(true);
          setInterimTranscript(
            language === "ta"
              ? "மொழி மற்றும் குரலை தானாக அறிகிறேன்..."
              : "Auto-detecting language & transcribing..."
          );
          void voiceApi
            .transcribeAudio(blob, ctrl.signal)
            .then(({ transcript, detected_language }) => {
              setInterimTranscript("");
              if (detected_language === "ta" || detected_language === "en") {
                notifyConversationLanguage(detected_language);
              }
              if (!transcript) {
                setVoiceError(
                  language === "ta"
                    ? "தெளிவாகக் கேட்கவில்லை, மீண்டும் கூறவும்."
                    : "Speech was unclear. Please repeat clearly."
                );
                return;
              }
              onFinalRef.current(transcript, activeMode);
            })
            .catch((err: unknown) => {
              setInterimTranscript("");
              if (
                (err as { name?: string })?.name === "CanceledError" ||
                (err as { name?: string })?.name === "AbortError"
              ) {
                return;
              }
              setVoiceError(
                "Could not transcribe speech automatically. Please check your connection and try again."
              );
            })
            .finally(() => {
              if (transcribeAbortCtrlRef.current === ctrl) {
                transcribeAbortCtrlRef.current = null;
              }
              setIsTranscribing(false);
            });
        };

        // Adaptive noise-floor calibration + non-clipping start/end VAD
        try {
          const ctx = new AudioContext();
          audioCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          src.connect(analyser);
          const freqArray = new Uint8Array(analyser.frequencyBinCount);
          const startedAt = performance.now();
          let lastSpeechAt = startedAt;
          let lastMeterPush = 0;
          let noiseFloorSum = 0;
          let noiseSamples = 0;
          let dynamicThreshold = 0.09;

          const tickVad = (ts: number) => {
            if (!mediaRecorderRef.current || mediaRecorderRef.current.state !== "recording") {
              return;
            }
            analyser.getByteFrequencyData(freqArray);
            let sum = 0;
            const bins: number[] = [];
            const step = Math.max(1, Math.floor(freqArray.length / 24));
            for (let i = 0; i < 24; i++) {
              const v = (freqArray[Math.min(i * step, freqArray.length - 1)] || 0) / 255;
              bins.push(Math.max(0.08, v));
              sum += v;
            }
            const level = Math.min(1, (sum / 24) * 1.9);

            // Calibrate room noise during the initial 250ms while audio is already buffered
            if (!hadSpeechActivity && ts - startedAt < 250) {
              noiseFloorSum += level;
              noiseSamples += 1;
              const floor = noiseFloorSum / Math.max(1, noiseSamples);
              dynamicThreshold = Math.max(0.06, Math.min(0.28, floor * 1.85 + 0.04));
            }

            if (level > dynamicThreshold) {
              hadSpeechActivity = true;
              lastSpeechAt = ts;
            } else if (hadSpeechActivity && ts - lastSpeechAt > 1350) {
              mediaRecorderRef.current.stop();
              return;
            } else if (!hadSpeechActivity && ts - startedAt > 7500) {
              mediaRecorderRef.current.stop();
              return;
            } else if (ts - startedAt > 30000) {
              mediaRecorderRef.current.stop();
              return;
            }

            if (ts - lastMeterPush >= 50) {
              lastMeterPush = ts;
              setWaveformBins(bins);
              setAudioLevel(level);
            }
            rafRef.current = requestAnimationFrame(tickVad);
          };
          rafRef.current = requestAnimationFrame(tickVad);
        } catch {
          // Manual stop remains available if AnalyserNode fails
        }

        // 100ms timeslices capture leading syllables cleanly without cutting off start of speech
        recorder.start(100);
        setIsListening(true);
      } catch (err: unknown) {
        stopAudioMeter();
        setIsListening(false);
        const errName = (err as { name?: string })?.name || "";
        setVoiceConversationModeState(false);
        setWakeWordEnabledState(false);
        setVoiceError(
          errName === "NotFoundError" || errName === "DevicesNotFoundError"
            ? "No working microphone detected. Check your audio input device and try again."
            : "Microphone permission denied. Allow microphone access in your browser to talk with LUNA."
        );
      } finally {
        startingMicRef.current = false;
      }
    },
    [language, notifyConversationLanguage, stopAudioMeter]
  );

  const startListening = useCallback(
    (modeOverride?: VoiceListenMode) => {
      clearRestartTimer();
      const Ctor = getSpeechRecognitionCtor();

      if (startingMicRef.current || recognitionRef.current || mediaRecorderRef.current) {
        return;
      }

      manualPauseRef.current = false;
      const activeMode: VoiceListenMode =
        modeOverride ||
        (voiceModeRef.current || wakeFollowUpRef.current
          ? "direct"
          : wakeWordRef.current
          ? "wake"
          : "direct");
      wakeFollowUpRef.current = false;
      setListenMode(activeMode);

      stopSpeaking();
      setVoiceError(null);
      setInterimTranscript("");

      // Direct speech always uses Smart Auto-Detect unified ASR (handles EN, TA, Tanglish & mixed speech cleanly).
      // Passive Wake standby uses lightweight local browser SpeechRecognition when available so it doesn't stream continuously until woken.
      if (activeMode === "direct" || !Ctor) {
        if (mediaRecorderSupported) {
          void startSmartAudioCapture(activeMode);
          return;
        }
        if (!Ctor) {
          setVoiceError(
            "Speech recognition is not supported in this browser. Try Chrome or Edge."
          );
          setVoiceConversationModeState(false);
          setWakeWordEnabledState(false);
          return;
        }
      }

      const recognition = new Ctor!();
      recognition.lang = autoSttLangRef.current;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      let finalCollected = "";
      const confidences: number[] = [];
      let fatalError = false;

      recognition.onstart = () => {
        void startAudioMeter();
      };

      recognition.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const alt = result[0];
          const txt = alt?.transcript || "";
          if (result.isFinal) {
            finalCollected += `${txt} `;
            if (typeof alt?.confidence === "number" && alt.confidence > 0) {
              confidences.push(alt.confidence);
            }
          } else {
            interim += txt;
          }
        }
        setInterimTranscript((finalCollected + interim).trim());
      };

      recognition.onerror = (event) => {
        if (
          event.error === "not-allowed" ||
          event.error === "service-not-allowed" ||
          event.error === "audio-capture"
        ) {
          fatalError = true;
          setVoiceConversationModeState(false);
          setWakeWordEnabledState(false);
          setVoiceError(
            event.error === "audio-capture"
              ? "No working microphone detected. Check your audio input device and try again."
              : "Microphone permission denied. Allow microphone access in your browser address bar to use voice commands."
          );
        } else if (event.error === "network") {
          fatalError = true;
          setVoiceError(
            "Speech recognition network error. Check your internet connection or type your message."
          );
        } else if (event.error === "language-not-supported") {
          setVoiceError(
            `Speech recognition locale (${recognition.lang}) is unavailable in this browser. Switching to English input fallback.`
          );
        } else if (event.error !== "no-speech" && event.error !== "aborted") {
          setVoiceError(`Microphone error: ${event.error || "unavailable"}`);
        }
        stopAudioMeter();
        setIsListening(false);
        recognitionRef.current = null;
      };

      recognition.onend = () => {
        stopAudioMeter();
        setIsListening(false);
        recognitionRef.current = null;
        const trimmed = finalCollected.trim();
        setInterimTranscript("");
        if (trimmed) {
          const avgConf =
            confidences.length > 0
              ? confidences.reduce((a, b) => a + b, 0) / confidences.length
              : 1;
          const wordCount = trimmed.split(/\s+/).length;
          const hasTamilChars = /[\u0B80-\u0BFF]/.test(trimmed);
          // Reject noisy low-confidence accidental captures instead of sending gibberish to AI
          if (avgConf < 0.32 && wordCount <= 3 && !hasTamilChars && activeMode === "direct") {
            setVoiceError(
              language === "ta"
                ? `தெளிவாகக் கேட்கவில்லை ("${trimmed}"). தயவுசெய்து மீண்டும் கூறவும்.`
                : `Uncertain speech ("${trimmed}"). Please repeat clearly.`
            );
            return;
          }
          onFinalRef.current(trimmed, activeMode);
          return;
        }
        // Re-arm hands-free listening on silence (no-speech) when Wake or Voice Loop is enabled
        if (
          !fatalError &&
          !manualPauseRef.current &&
          !isSpeakingRef.current &&
          !isBusyRef.current &&
          (voiceModeRef.current || wakeWordRef.current)
        ) {
          restartTimerRef.current = window.setTimeout(() => {
            if (
              !manualPauseRef.current &&
              !isSpeakingRef.current &&
              !isBusyRef.current &&
              (voiceModeRef.current || wakeWordRef.current)
            ) {
              startListening();
            }
          }, 350);
        }
      };

      recognitionRef.current = recognition;
      setIsListening(true);
      try {
        recognition.start();
      } catch {
        setIsListening(false);
        recognitionRef.current = null;
        stopAudioMeter();
      }
    },
    [clearRestartTimer, language, mediaRecorderSupported, startAudioMeter, startSmartAudioCapture, stopAudioMeter, stopSpeaking]
  );

  const pickBrowserVoice = useCallback(
    (langCode: LanguageCode): SpeechSynthesisVoice | null => {
      const femalePool = voices.filter((v) => !MALE_VOICE_NAME_RE.test(v.name));
      const pool = femalePool.length > 0 ? femalePool : voices;
      if (pool.length === 0) return null;
      const profile = languageProfiles?.find((p) => p.code === langCode);
      const keywords = profile?.preferred_voice_keywords || [];

      for (const kw of keywords) {
        const found = pool.find((v) =>
          v.name.toLowerCase().includes(kw.toLowerCase())
        );
        if (found) return found;
      }

      const targetPrefix = langCode === "ta" ? "ta" : "en";
      const naturalMatch = pool.find(
        (v) =>
          v.lang.toLowerCase().startsWith(targetPrefix) &&
          (v.name.toLowerCase().includes("natural") ||
            v.name.toLowerCase().includes("google") ||
            v.name.toLowerCase().includes("ava") ||
            v.name.toLowerCase().includes("zira"))
      );
      if (naturalMatch) return naturalMatch;

      return (
        pool.find((v) => v.lang.toLowerCase().startsWith(targetPrefix)) || null
      );
    },
    [languageProfiles, voices]
  );

  const speakWithBrowserFallback = useCallback(
    (clean: string, targetLang: LanguageCode, token: number) => {
      if (!ttsSupported || mutedRef.current || speakTokenRef.current !== token) {
        return;
      }
      const sentences = splitSpeechSentences(clean);
      const selectedVoice = pickBrowserVoice(targetLang);
      let idx = 0;
      let energyBoost = 0.65;

      let lastAnimPush = 0;
      const animateSpeech = (ts: number) => {
        if (speakTokenRef.current !== token) return;
        if (ts - lastAnimPush >= 50) {
          lastAnimPush = ts;
          const t = ts * 0.012;
          energyBoost = Math.max(0.32, energyBoost * 0.93);
          const bins = Array.from({ length: 24 }, (_, bIdx) => {
            const wave =
              0.35 +
              0.35 * Math.sin(t + bIdx * 0.52) +
              0.2 * Math.cos(t * 1.7 - bIdx * 0.3);
            return Math.min(1, Math.max(0.1, wave * energyBoost));
          });
          setWaveformBins(bins);
          setAudioLevel(Math.min(1, energyBoost * (0.65 + 0.35 * Math.sin(t))));
        }
        speakAnimRef.current = requestAnimationFrame(animateSpeech);
      };

      const speakNext = () => {
        if (speakTokenRef.current !== token || mutedRef.current) return;
        if (idx >= sentences.length) {
          stopSpeaking();
          if (
            !manualPauseRef.current &&
            !isBusyRef.current &&
            (voiceModeRef.current || wakeWordRef.current || wakeFollowUpRef.current) &&
            !mutedRef.current
          ) {
            setTimeout(() => startListening(), 320);
          }
          return;
        }
        const utterance = new SpeechSynthesisUtterance(sentences[idx]);
        idx += 1;
        utterance.lang = targetLang === "ta" ? "ta-IN" : "en-US";
        utterance.rate = targetLang === "ta" ? 1.08 : 0.94;
        utterance.pitch = 1.0;
        if (selectedVoice) utterance.voice = selectedVoice;

        utterance.onboundary = () => {
          energyBoost = 0.92;
        };
        if (idx === 1) {
          utterance.onstart = () => {
            if (speakTokenRef.current !== token) return;
            setIsSpeaking(true);
            speakAnimRef.current = requestAnimationFrame(animateSpeech);
          };
        }
        utterance.onend = () => speakNext();
        utterance.onerror = () => stopSpeaking();
        window.speechSynthesis.speak(utterance);
      };

      speakNext();
    },
    [pickBrowserVoice, startListening, stopSpeaking, ttsSupported]
  );

  const playSingleBlob = useCallback(
    async (
      blobPromise: Promise<Blob | null>,
      clean: string,
      targetLang: LanguageCode,
      token: number
    ): Promise<void> => {
      if (speakTokenRef.current !== token || mutedRef.current) return;
      const blob = await blobPromise;
      if (speakTokenRef.current !== token || mutedRef.current) return;

      if (!blob) {
        // Fallback single-chunk browser SpeechSynthesis when neural audio unavailable
        await new Promise<void>((resolve) => {
          if (!ttsSupported || speakTokenRef.current !== token || mutedRef.current) {
            resolve();
            return;
          }
          speakResolverRef.current = resolve;
          const utterance = new SpeechSynthesisUtterance(clean);
          utterance.lang = targetLang === "ta" ? "ta-IN" : "en-US";
          utterance.rate = targetLang === "ta" ? 1.08 : 0.94;
          const v = pickBrowserVoice(targetLang);
          if (v) utterance.voice = v;
          let lastFB = 0;
          const animFB = (ts: number) => {
            if (speakTokenRef.current !== token || speakResolverRef.current !== resolve) return;
            if (ts - lastFB >= 50) {
              lastFB = ts;
              const t = ts * 0.012;
              setWaveformBins(
                Array.from({ length: 24 }, (_, idx) =>
                  Math.max(0.15, 0.42 + 0.35 * Math.sin(t + idx * 0.45))
                )
              );
              setAudioLevel(0.55 + 0.2 * Math.sin(t));
            }
            speakAnimRef.current = requestAnimationFrame(animFB);
          };
          utterance.onstart = () => {
            setIsSpeaking(true);
            speakAnimRef.current = requestAnimationFrame(animFB);
          };
          utterance.onend = () => {
            if (speakResolverRef.current === resolve) speakResolverRef.current = null;
            resolve();
          };
          utterance.onerror = () => {
            if (speakResolverRef.current === resolve) speakResolverRef.current = null;
            resolve();
          };
          window.speechSynthesis.speak(utterance);
        });
        return;
      }

      const getOrCreatePlaybackCtx = () => {
        if (!playbackCtxRef.current || playbackCtxRef.current.state === "closed") {
          playbackCtxRef.current = new AudioContext();
        }
        if (playbackCtxRef.current.state === "suspended") {
          void playbackCtxRef.current.resume().catch(() => {});
        }
        return playbackCtxRef.current;
      };

      // Decode MP3 into float32 PCM via a single shared AudioContext + compressor for crackle-free consistent output
      try {
        const ctx = getOrCreatePlaybackCtx();
        const arrayBuf = await blob.arrayBuffer();
        if (speakTokenRef.current !== token || mutedRef.current) return;
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        if (speakTokenRef.current !== token || mutedRef.current) return;

        await new Promise<void>((resolve) => {
          speakResolverRef.current = resolve;
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          bufferSourceRef.current = src;

          const compressor = ctx.createDynamicsCompressor();
          compressor.threshold.setValueAtTime(-2, ctx.currentTime);
          compressor.knee.setValueAtTime(6, ctx.currentTime);
          compressor.ratio.setValueAtTime(3.0, ctx.currentTime);
          compressor.attack.setValueAtTime(0.004, ctx.currentTime);
          compressor.release.setValueAtTime(0.12, ctx.currentTime);

          const gainNode = ctx.createGain();
          gainNode.gain.setValueAtTime(0.02, ctx.currentTime);
          gainNode.gain.linearRampToValueAtTime(1.0, ctx.currentTime + 0.012);

          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;

          src.connect(compressor);
          compressor.connect(gainNode);
          gainNode.connect(analyser);
          analyser.connect(ctx.destination);

          const freqData = new Uint8Array(analyser.frequencyBinCount);
          let lastAudioPush = 0;
          const tickPcmAudio = (ts: number) => {
            if (speakTokenRef.current !== token || bufferSourceRef.current !== src) return;
            if (ts - lastAudioPush >= 50) {
              lastAudioPush = ts;
              analyser.getByteFrequencyData(freqData);
              const bins: number[] = [];
              let sum = 0;
              const step = Math.max(1, Math.floor(freqData.length / 24));
              for (let i = 0; i < 24; i++) {
                const v = (freqData[Math.min(i * step, freqData.length - 1)] || 0) / 255;
                bins.push(Math.max(0.08, v));
                sum += v;
              }
              setWaveformBins(bins);
              setAudioLevel(Math.min(1, (sum / 24) * 2.0));
            }
            speakAnimRef.current = requestAnimationFrame(tickPcmAudio);
          };

          const finishPcm = () => {
            if (speakAnimRef.current !== null) {
              cancelAnimationFrame(speakAnimRef.current);
              speakAnimRef.current = null;
            }
            if (bufferSourceRef.current === src) {
              bufferSourceRef.current = null;
            }
            try {
              src.disconnect();
              compressor.disconnect();
              gainNode.disconnect();
              analyser.disconnect();
            } catch {
              // ignore
            }
            if (speakResolverRef.current === resolve) {
              speakResolverRef.current = null;
            }
            resolve();
          };

          src.onended = finishPcm;
          setIsSpeaking(true);
          speakAnimRef.current = requestAnimationFrame(tickPcmAudio);
          src.start(0);
        });
        return;
      } catch {
        // Fallback smoothly to HTMLAudioElement if decodeAudioData fails
      }

      await new Promise<void>((resolve) => {
        speakResolverRef.current = resolve;
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioElRef.current = audio;

        const cleanupAudio = () => {
          if (speakAnimRef.current !== null) {
            cancelAnimationFrame(speakAnimRef.current);
            speakAnimRef.current = null;
          }
          if (audioUrlRef.current === url) {
            URL.revokeObjectURL(url);
            audioUrlRef.current = null;
          }
          if (audioElRef.current === audio) {
            audioElRef.current = null;
          }
          if (speakResolverRef.current === resolve) {
            speakResolverRef.current = null;
          }
        };

        let lastVisPush = 0;
        const tickVisual = (ts: number) => {
          if (speakTokenRef.current !== token || audioElRef.current !== audio) return;
          if (ts - lastVisPush >= 50) {
            lastVisPush = ts;
            const t = ts * 0.014;
            setWaveformBins(
              Array.from({ length: 24 }, (_, i) =>
                Math.max(0.15, 0.45 + 0.4 * Math.sin(t + i * 0.45))
              )
            );
            setAudioLevel(0.6 + 0.25 * Math.sin(t));
          }
          speakAnimRef.current = requestAnimationFrame(tickVisual);
        };
        speakAnimRef.current = requestAnimationFrame(tickVisual);

        audio.onended = () => {
          cleanupAudio();
          resolve();
        };
        audio.onerror = () => {
          cleanupAudio();
          resolve();
        };

        setIsSpeaking(true);
        void audio.play().catch(() => {
          cleanupAudio();
          resolve();
        });
      });
    },
    [pickBrowserVoice, ttsSupported]
  );

  const drainSpeechQueue = useCallback(
    async (token: number) => {
      if (speechWorkerRunningRef.current) return;
      speechWorkerRunningRef.current = true;
      try {
        while (speakTokenRef.current === token && !mutedRef.current) {
          const nextItem = speechQueueRef.current.shift();
          if (!nextItem) {
            if (speechStreamActiveRef.current) {
              await new Promise((r) => window.setTimeout(r, 60));
              continue;
            }
            break;
          }
          await playSingleBlob(
            nextItem.blobPromise,
            nextItem.cleanText,
            nextItem.targetLang,
            token
          );
        }
      } finally {
        speechWorkerRunningRef.current = false;
        if (speakTokenRef.current === token) {
          setIsSpeaking(false);
          setAudioLevel(0);
          setWaveformBins(DEFAULT_BINS);
          if (audioCtxRef.current && !isListeningRef.current) {
            void audioCtxRef.current.close().catch(() => {});
            audioCtxRef.current = null;
          }
          if (
            !manualPauseRef.current &&
            !isBusyRef.current &&
            (voiceModeRef.current || wakeWordRef.current || wakeFollowUpRef.current) &&
            !mutedRef.current
          ) {
            setTimeout(() => startListening(), 280);
          }
        }
      }
    },
    [playSingleBlob, startListening]
  );

  const enqueueAudioSegment = useCallback(
    (rawSegment: string, _langOverride: LanguageCode | undefined, token: number) => {
      if (mutedRef.current || speakTokenRef.current !== token) return;
      const clean = cleanTextForSpeech(rawSegment);
      if (!clean || !/[A-Za-z0-9\u0B80-\u0BFF]/.test(clean)) return;

      const hasTamilScript = /[\u0B80-\u0BFF]/.test(clean);
      const targetLang: LanguageCode = hasTamilScript ? "ta" : "en";

      if (!speechAbortCtrlRef.current || speechAbortCtrlRef.current.signal.aborted) {
        speechAbortCtrlRef.current = new AbortController();
      }
      const abortSignal = speechAbortCtrlRef.current.signal;

      const fetchWithOneRetry = async (): Promise<Blob | null> => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (abortSignal.aborted) return null;
          try {
            return await voiceApi.synthesizeSpeech(
              {
                text: clean,
                language: targetLang,
                voice_id: LUNA_FIXED_VOICE_ID,
                rate: "auto",
              },
              abortSignal
            );
          } catch (err: unknown) {
            const name = (err as { name?: string })?.name;
            if (name === "AbortError" || name === "CanceledError" || attempt === 1) {
              return null;
            }
          }
        }
        return null;
      };
      const blobPromise = fetchWithOneRetry();

      speechQueueRef.current.push({ cleanText: clean, targetLang, blobPromise });
      void drainSpeechQueue(token);
    },
    [drainSpeechQueue]
  );

  void selectedVoiceId;

  const beginSpeechStream = useCallback(
    (langOverride?: LanguageCode) => {
      if (mutedRef.current) return;
      stopSpeaking();
      speechAbortCtrlRef.current = new AbortController();
      speechStreamLangRef.current = langOverride || language;
      speechStreamBufRef.current = "";
      speechStreamChunkCountRef.current = 0;
      speechStreamActiveRef.current = true;
    },
    [language, stopSpeaking]
  );

  const pushSpeechStreamDelta = useCallback(
    (delta: string) => {
      if (!speechStreamActiveRef.current || mutedRef.current || !delta) return;
      speechStreamBufRef.current += delta;

      // Wait for complete fenced code blocks before queuing spoken summary
      const openFences = (speechStreamBufRef.current.match(/```/g) || []).length;
      if (openFences % 2 === 1) return;

      // Flush first sentence fast (>= 55 chars) for low latency, then larger chunks (>= 220 chars) for seamless intonation
      const buf = speechStreamBufRef.current;
      const minChars = speechStreamChunkCountRef.current === 0 ? 55 : 220;
      const match = buf.match(/^(.*?(?<!\b\d)(?<!\.\d)[.!?।]\s+|.*?\n{2,})/s);
      if (match && match[1].trim().length >= minChars) {
        const segment = match[1];
        speechStreamBufRef.current = buf.slice(segment.length);
        speechStreamChunkCountRef.current += 1;
        enqueueAudioSegment(
          segment,
          speechStreamLangRef.current,
          speakTokenRef.current
        );
      }
    },
    [enqueueAudioSegment]
  );

  const endSpeechStream = useCallback(() => {
    if (!speechStreamActiveRef.current) return;
    speechStreamActiveRef.current = false;
    const tail = speechStreamBufRef.current.trim();
    speechStreamBufRef.current = "";
    if (tail) {
      enqueueAudioSegment(tail, speechStreamLangRef.current, speakTokenRef.current);
    }
  }, [enqueueAudioSegment]);

  const speakText = useCallback(
    (rawText: string, langOverride?: LanguageCode) => {
      if (mutedRef.current) return;
      const clean = cleanTextForSpeech(rawText);
      if (!clean) return;

      stopSpeaking();
      speechAbortCtrlRef.current = new AbortController();
      const token = speakTokenRef.current;
      const chunks = splitSpeechSentences(clean);
      for (const chunk of chunks) {
        enqueueAudioSegment(chunk, langOverride, token);
      }
    },
    [enqueueAudioSegment, stopSpeaking]
  );

  void speakWithBrowserFallback;

  const testVoice = useCallback(async () => {
    // Stop any existing playback or in-flight test cleanly to guarantee zero overlap
    stopSpeaking();
    setVoiceError(null);
    if (mutedRef.current) {
      setIsMuted(false);
      mutedRef.current = false;
    }

    const token = speakTokenRef.current;
    const ctrl = new AbortController();
    speechAbortCtrlRef.current = ctrl;
    setIsTestingVoice(true);

    const testPhrase =
      "Hello, I am Luna, your personal AI assistant. How can I help you today? வணக்கம்! நான் லூனா. உங்களுக்கு எப்படி உதவ முடியும்?";

    try {
      const audioBlob = await voiceApi.synthesizeSpeech(
        {
          text: testPhrase,
          language: "en",
          voice_id: LUNA_FIXED_VOICE_ID,
          rate: "auto",
        },
        ctrl.signal
      );

      if (speakTokenRef.current !== token) return;
      if (!audioBlob || audioBlob.size < 128) {
        throw new Error("Voice test returned empty audio from TTS engine.");
      }

      await playSingleBlob(
        Promise.resolve(audioBlob),
        testPhrase,
        "en",
        token
      );
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "CanceledError" || (err as { name?: string })?.name === "AbortError") {
        return;
      }
      if (speakTokenRef.current === token) {
        setVoiceError(
          "Voice test failed: unable to reach LUNA Neural TTS service. Please check your connection and try again."
        );
      }
    } finally {
      if (speakTokenRef.current === token) {
        setIsTestingVoice(false);
        setIsSpeaking(false);
        setAudioLevel(0);
        setWaveformBins(DEFAULT_BINS);
      }
    }
  }, [playSingleBlob, stopSpeaking]);

  const setVoiceConversationMode = useCallback(
    (enabled: boolean) => {
      setVoiceConversationModeState(enabled);
      voiceModeRef.current = enabled;
      if (enabled) {
        manualPauseRef.current = false;
        if (!isBusyRef.current && !isSpeakingRef.current && !isListeningRef.current) {
          startListening("direct");
        }
      } else if (!wakeWordRef.current) {
        stopListening(true);
      }
    },
    [startListening, stopListening]
  );

  const setWakeWordEnabled = useCallback(
    (enabled: boolean) => {
      setWakeWordEnabledState(enabled);
      wakeWordRef.current = enabled;
      if (enabled) {
        manualPauseRef.current = false;
        if (!isBusyRef.current && !isSpeakingRef.current && !isListeningRef.current) {
          startListening(voiceModeRef.current ? "direct" : "wake");
        }
      } else if (!voiceModeRef.current) {
        stopListening(true);
      }
    },
    [startListening, stopListening]
  );

  const armWakeFollowUp = useCallback(() => {
    wakeFollowUpRef.current = true;
    manualPauseRef.current = false;
  }, []);

  const resumeHandsFreeIfNeeded = useCallback(() => {
    if (
      !manualPauseRef.current &&
      !isBusyRef.current &&
      !isSpeakingRef.current &&
      !isListeningRef.current &&
      (voiceModeRef.current || wakeWordRef.current || wakeFollowUpRef.current)
    ) {
      startListening();
    }
  }, [startListening]);

  // Automatically resume hands-free listening when assistant finishes generating without speaking (e.g. muted)
  useEffect(() => {
    if (
      !isBusy &&
      !isTranscribing &&
      !isSpeaking &&
      !isListening &&
      !manualPauseRef.current &&
      !voiceError &&
      (voiceConversationMode || wakeWordEnabled)
    ) {
      const id = window.setTimeout(() => {
        if (
          !isBusyRef.current &&
          !isSpeakingRef.current &&
          !isListeningRef.current &&
          !manualPauseRef.current &&
          (voiceModeRef.current || wakeWordRef.current)
        ) {
          startListening();
        }
      }, 400);
      return () => window.clearTimeout(id);
    }
  }, [
    isBusy,
    isListening,
    isSpeaking,
    isTranscribing,
    startListening,
    voiceConversationMode,
    voiceError,
    wakeWordEnabled,
  ]);

  // Keep UI language (EN / தமிழ்) independent from voice recognition sessions

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (next) {
        stopSpeaking();
      }
      return next;
    });
  }, [stopSpeaking]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening(true);
    } else {
      startListening("direct");
    }
  }, [isListening, startListening, stopListening]);

  useEffect(() => {
    return () => {
      clearRestartTimer();
      stopListening(true);
      stopSpeaking();
      if (playbackCtxRef.current && playbackCtxRef.current.state !== "closed") {
        void playbackCtxRef.current.close().catch(() => {});
        playbackCtxRef.current = null;
      }
    };
  }, [clearRestartTimer, stopListening, stopSpeaking]);

  return {
    sttSupported,
    ttsSupported,
    isListening,
    isSpeaking,
    isTestingVoice,
    isMuted,
    isTranscribing,
    voiceConversationMode,
    wakeWordEnabled,
    listenMode,
    notifyConversationLanguage,
    interimTranscript,
    audioLevel,
    waveformBins,
    voiceError,
    fixedVoice,
    selectedVoiceId,
    testVoice,
    setVoiceConversationMode,
    setWakeWordEnabled,
    armWakeFollowUp,
    resumeHandsFreeIfNeeded,
    startListening,
    stopListening,
    toggleListening,
    speakText,
    beginSpeechStream,
    pushSpeechStreamDelta,
    endSpeechStream,
    stopSpeaking,
    toggleMute,
    clearVoiceError: () => setVoiceError(null),
  };
}
