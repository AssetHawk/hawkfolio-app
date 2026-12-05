import * as React from "react";

import { cn } from "@/client/lib/utils";
import type { Color } from "./_shared/variants";

export type BadgeVariant = "solid" | "soft" | "outline";

/** Static (non-interactive) variant×color classes for badges. */
const BADGE_CLASSES: Record<BadgeVariant, Record<Color, string>> = {
  solid: {
    neutral: "bg-bone text-navy-deep",
    primary: "bg-gold text-navy-deep",
    destructive: "bg-loss text-navy-deep",
  },
  soft: {
    neutral: "bg-navy-lift text-bone-dim",
    primary: "bg-gold/12 text-gold",
    destructive: "bg-loss/12 text-loss",
  },
  outline: {
    neutral: "border border-line-bright text-bone-dim",
    primary: "border border-gold-deep text-gold",
    destructive: "border border-loss-deep text-loss",
  },
};

export interface BadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "color"> {
  /** @default "soft" */
  variant?: BadgeVariant;
  /** @default "neutral" */
  color?: Color;
}

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = "soft", color = "neutral", ...props }, ref) => (
    <span
      ref={ref}
      className={cn(
        "inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium",
        BADGE_CLASSES[variant][color],
        className
      )}
      {...props}
    />
  )
);
Badge.displayName = "Badge";

export { Badge };
