"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/mat", label: "Ukesmeny" },
  { href: "/mat/oppskrifter", label: "Oppskrifter" },
  { href: "/mat/historikk", label: "Historikk" },
];

export function MatTabs() {
  const pathname = usePathname();
  return (
    <nav className="mx-5 mb-5 flex rounded-md bg-muted p-1" aria-label="Mat">
      {TABS.map((t) => {
        const active = t.href === "/mat" ? pathname === "/mat" : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-10 flex-1 items-center justify-center rounded-sm text-sm transition-colors",
              active ? "bg-surface font-medium shadow-sm" : "text-muted-foreground",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
