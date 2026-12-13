import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide transition-colors",
  {
    variants: {
      variant: {
        cyan: "border-cyan-400/40 bg-cyan-500/10 text-cyan-300",
        blue: "border-sky-400/40 bg-sky-500/10 text-sky-300",
        emerald: "border-emerald-400/40 bg-emerald-500/10 text-emerald-300",
        amber: "border-amber-400/40 bg-amber-500/10 text-amber-300",
        red: "border-red-400/40 bg-red-500/10 text-red-300",
        slate: "border-slate-600/50 bg-slate-800/50 text-slate-300",
      },
    },
    defaultVariants: {
      variant: "cyan",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
