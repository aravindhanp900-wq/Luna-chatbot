import React from "react";
import { cn } from "@/lib/utils";
import type { AssistantState } from "@/types/index";

interface AudioWaveformProps {
  bins: number[];
  state: AssistantState;
  className?: string;
}

export const AudioWaveform = React.memo(function AudioWaveform({
  bins,
  state,
  className,
}: AudioWaveformProps) {
  const isActive = state === "listening" || state === "speaking";

  return (
    <div
      className={cn(
        "flex h-10 items-center justify-center gap-[3px] px-2",
        className
      )}
      aria-label="Audio activity waveform"
    >
      {bins.map((val, idx) => {
        const heightPct = Math.min(
          100,
          Math.max(12, Math.round((isActive ? val : 0.14) * 100))
        );
        return (
          <span
            key={idx}
            className={cn(
              "w-[3px] rounded-full transition-all duration-75",
              state === "listening" &&
                "bg-gradient-to-t from-cyan-500 to-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.65)]",
              state === "speaking" &&
                "bg-gradient-to-t from-sky-500 to-cyan-300 shadow-[0_0_8px_rgba(56,189,248,0.65)]",
              state === "thinking" &&
                "bg-indigo-400/75 animate-pulse",
              state === "processing" &&
                "bg-sky-400/80 animate-pulse",
              state === "idle" && "bg-sky-500/30"
            )}
            style={{
              height:
                state === "thinking" || state === "processing"
                  ? `${24 + ((idx * 17) % 55)}%`
                  : `${heightPct}%`,
            }}
          />
        );
      })}
    </div>
  );
});
