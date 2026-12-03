import { Star } from "lucide-react";
import { cn } from "@/lib/utils";

export function Stars({ value, className }: { value: number | null; className?: string }) {
  if (value === null) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 text-sm text-muted-foreground", className)}>
      <Star className="size-3.5 fill-accent text-accent" />
      {value.toLocaleString("nb-NO", { maximumFractionDigits: 1 })}
    </span>
  );
}
