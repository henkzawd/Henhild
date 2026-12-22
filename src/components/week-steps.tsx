import Link from "next/link";
import { cn } from "@/lib/utils";

const STEPS = [
  { label: "Meny", href: "/mat" },
  { label: "Handleliste", href: "/handleliste" },
  { label: "Oda", href: null },
  { label: "Bestilt", href: null },
] as const;

/** Where we are in the week's shop: Meny → Handleliste → Oda → Bestilt. */
export function WeekSteps({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <ol aria-label="Ukehandelen" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {STEPS.map(({ label, href }, i) => {
        const now = i + 1 === step;
        const text = (
          <span aria-current={now ? "step" : undefined} className={cn(now && "font-medium text-foreground")}>
            {i + 1} {label}
          </span>
        );
        return (
          <li key={label} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden>·</span>}
            {href && i + 1 < step ? <Link href={href}>{text}</Link> : text}
          </li>
        );
      })}
    </ol>
  );
}
