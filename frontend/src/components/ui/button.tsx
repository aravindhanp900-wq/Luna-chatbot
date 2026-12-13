import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        default:
          "bg-gradient-to-r from-cyan-500 to-sky-500 text-slate-950 font-semibold shadow-neon-cyan hover:from-cyan-400 hover:to-sky-400 active:scale-[0.98]",
        hud: "bg-cyan-500/10 text-cyan-300 border border-cyan-400/35 hover:bg-cyan-500/20 hover:border-cyan-300/60 hover:shadow-neon-cyan",
        ghost:
          "text-slate-300 hover:bg-cyan-500/10 hover:text-cyan-200",
        destructive:
          "bg-red-500/15 text-red-300 border border-red-500/35 hover:bg-red-500/25",
        outline:
          "border border-sky-500/30 bg-slate-950/60 text-slate-200 hover:border-cyan-400/60 hover:bg-sky-950/40",
      },
      size: {
        default: "h-10 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-xs",
        lg: "h-11 rounded-xl px-6 text-base",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
