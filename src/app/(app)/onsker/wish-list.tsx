"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Gift, Plus, RefreshCw, TrendingDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import type { Wish } from "@/lib/wishes/check";
import { addDays, formatDay, todayInOslo } from "@/lib/dates";
import { daysUntil, describeLeft } from "@/lib/wishes/needed";
import { useSafeTransition } from "@/components/safe-transition";
import { addManualPrice, checkPriceNow, deleteWish, saveWish, setWishStatus, type Result, type WishInput } from "./actions";
import { PriceChart, type PricePoint } from "./price-chart";

const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;
const FREQ = { daily: "Hver dag", weekly: "Hver uke", never: "Aldri" } as const;
const PRIORITY: Record<number, string> = { 1: "Høy", 2: "Middels", 3: "Lav" };
const ago = (iso: string) => new Date(iso).toLocaleDateString("nb-NO", { day: "numeric", month: "short", timeZone: "Europe/Oslo" });

export function WishList({
  wishes,
  history,
  focusId,
  claude,
}: {
  wishes: Wish[];
  history: Record<string, PricePoint[]>;
  focusId: string | null;
  claude: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(focusId);
  const [adding, setAdding] = useState(false);
  const router = useRouter();
  // New wishes whose first price is being found on the server. The page looks again until it is there.
  const [searching, setSearching] = useState<string[]>([]);
  const looking = searching.filter((id) => wishes.some((w) => w.id === id && !w.last_checked_at));
  const isLooking = looking.length > 0;
  useEffect(() => {
    if (!isLooking) return;
    const again = setInterval(() => router.refresh(), 5_000);
    const giveUp = setTimeout(() => setSearching([]), 180_000);
    return () => {
      clearInterval(again);
      clearTimeout(giveUp);
    };
  }, [isLooking, router]);
  // Things needed within a month come first, soonest at the top.
  const soon = addDays(todayInOslo(), 30);
  const urgent = (w: Wish) => (w.needed_by && w.needed_by <= soon ? w.needed_by : null);
  const active = wishes
    .filter((w) => w.status === "active")
    .sort((a, b) => (urgent(a) ?? "9999").localeCompare(urgent(b) ?? "9999"));
  const bought = wishes.filter((w) => w.status === "bought");

  return (
    <div className="space-y-4 px-5 pb-10">
      {adding ? (
        <WishForm
          claude={claude}
          onDone={(id) => {
            setAdding(false);
            if (id) setSearching((s) => [...s, id]);
          }}
        />
      ) : (
        <Button className="w-full" onClick={() => setAdding(true)}>
          <Plus /> Nytt ønske
        </Button>
      )}

      {!active.length && !adding && (
        <EmptyState icon={<Gift />} title="Ingen ønsker ennå">
          Legg inn større ting dere vurderer å kjøpe. Appen følger med på prisen og sier fra når den faller.
        </EmptyState>
      )}

      <ul className="space-y-3">
        {active.map((w) => (
          <WishCard
            key={w.id}
            wish={w}
            points={history[w.id] ?? []}
            open={openId === w.id}
            claude={claude}
            looking={looking.includes(w.id)}
            onToggle={() => setOpenId(openId === w.id ? null : w.id)}
          />
        ))}
      </ul>

      {bought.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Kjøpt ({bought.length})</summary>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-surface">
            {bought.map((w) => (
              <li key={w.id} className="flex items-center justify-between px-4 py-3">
                <span>{w.title}</span>
                <span className="tabular-nums text-muted-foreground">{w.last_price !== null ? kr(w.last_price) : ""}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function WishCard({
  wish: w,
  points,
  open,
  claude,
  looking,
  onToggle,
}: {
  wish: Wish;
  points: PricePoint[];
  open: boolean;
  claude: boolean;
  looking: boolean;
  onToggle: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [manual, setManual] = useState({ price: "", store: "" });
  const [busy, start] = useSafeTransition();
  const run = (fn: () => Promise<Result>) =>
    start(async () => {
      const res = await fn();
      setMessage(res.ok ? (res.message ? { ok: true, text: res.message } : null) : { ok: false, text: res.error });
    });
  const link = w.last_price_url ?? w.url;
  const underTarget = w.target_price !== null && w.last_price !== null && w.last_price <= w.target_price;
  const goodDeal = !!w.deal_note && (/^Laveste/.test(w.deal_note) || Number(w.deal_note.match(/^(\d+) % under/)?.[1] ?? 0) >= 15);

  return (
    <li className="rounded-lg border border-border bg-surface">
      <button className="flex w-full items-start gap-3 p-4 text-left" onClick={onToggle}>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{w.title}</span>
          <span className="block text-xs text-muted-foreground">
            {w.needed_by && <NeededBy date={w.needed_by} />}
            {w.priority === 1 && "Høy prioritet · "}
            {w.last_checked_at ? `Sjekket ${ago(w.last_checked_at)}` : looking ? "Finner pris …" : "Ikke sjekket ennå"} · {FREQ[w.check_frequency]}
          </span>
        </span>
        <span className="text-right">
          <span className="block tabular-nums">{w.last_price !== null ? kr(w.last_price) : "–"}</span>
          {underTarget || goodDeal ? (
            <span className="flex items-center justify-end gap-1 text-xs text-success">
              <TrendingDown className="size-3.5" /> {underTarget ? "Under målet" : "God pris"}
            </span>
          ) : (
            w.target_price !== null && <span className="block text-xs text-muted-foreground">mål {kr(w.target_price)}</span>
          )}
        </span>
      </button>

      {open && (
        <div className="border-t border-border p-4 text-sm">
          {editing ? (
            <WishForm id={w.id} initial={w} claude={claude} onDone={() => setEditing(false)} />
          ) : (
            <>
              {w.last_price !== null && (
                <p>
                  Nå {kr(w.last_price)}
                  {w.last_store ? ` hos ${w.last_store}` : ""}
                  {w.lowest_price !== null && w.lowest_price < w.last_price ? ` · lavest ${kr(w.lowest_price)}` : ""}
                </p>
              )}
              {w.deal_note && <p className="mt-1 text-muted-foreground">{w.deal_note}</p>}
              {(w.usual_price !== null || w.lowest_90d !== null) && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {[
                    w.usual_price !== null && `Vanlig pris ${kr(w.usual_price)}`,
                    w.lowest_90d !== null && `laveste siste 3 mnd. ${kr(w.lowest_90d)}`,
                    w.history_source && `ifølge ${w.history_source}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </p>
              )}
              {w.check_error && <p className="mt-1 text-muted-foreground">Sist: {w.check_error}</p>}
              {w.notes && <p className="mt-1 text-muted-foreground">{w.notes}</p>}
              <PriceChart points={points} target={w.target_price} title={w.title} />
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => checkPriceNow(w.id))}>
                  <RefreshCw className={busy ? "animate-spin" : ""} /> {busy ? "Sjekker …" : "Sjekk pris nå"}
                </Button>
                {link && (
                  <a
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-4"
                  >
                    <ExternalLink className="size-4" /> Til butikken
                  </a>
                )}
              </div>
              {message && <p className={`mt-2 ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>}

              <form
                className="mt-4 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(async () => {
                    const res = await addManualPrice(w.id, Number(manual.price.replace(/\s/g, "").replace(",", ".")), manual.store);
                    if (res.ok) setManual({ price: "", store: "" });
                    return res;
                  });
                }}
              >
                <Input className="h-10" inputMode="decimal" placeholder="Pris du så" value={manual.price} onChange={(e) => setManual({ ...manual, price: e.target.value })} />
                <Input className="h-10" placeholder="Butikk" value={manual.store} onChange={(e) => setManual({ ...manual, store: e.target.value })} />
                <Button size="sm" variant="outline" disabled={busy || !manual.price}>
                  Lagre
                </Button>
              </form>

              <div className="mt-4 flex gap-4 text-sm">
                <button className="underline" onClick={() => setEditing(true)}>
                  Endre
                </button>
                <button className="underline" onClick={() => run(() => setWishStatus(w.id, "bought"))}>
                  Kjøpt
                </button>
                <button className="text-danger underline" onClick={() => run(() => deleteWish(w.id))}>
                  Slett
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function WishForm({ id = null, initial, claude, onDone }: { id?: string | null; initial?: Wish; claude: boolean; onDone: (searchingId?: string) => void }) {
  const [v, setV] = useState({
    title: initial?.title ?? "",
    url: initial?.url ?? "",
    notes: initial?.notes ?? "",
    target: initial?.target_price !== null && initial?.target_price !== undefined ? String(initial.target_price) : "",
    check_frequency: (initial?.check_frequency ?? "weekly") as WishInput["check_frequency"],
    priority: initial?.priority ?? 2,
    needed_by: initial?.needed_by ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await saveWish(id, {
            title: v.title,
            url: v.url || null,
            notes: v.notes || null,
            target_price: v.target ? Number(v.target.replace(/\s/g, "").replace(",", ".")) : null,
            check_frequency: v.check_frequency,
            priority: v.priority,
            needed_by: v.needed_by || null,
          });
          if (!res.ok) return setError(res.error);
          onDone(!id && v.check_frequency !== "never" ? res.id : undefined);
        });
      }}
    >
      <Input placeholder="Hva, f.eks. «Thule Urban Glide 3»" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} required />
      <Input
        placeholder="Lenke til produktet (valgfritt)"
        inputMode="url"
        value={v.url}
        onChange={(e) => setV({ ...v, url: e.target.value })}
      />
      <Input placeholder="Detaljer: farge, størrelse … (valgfritt)" value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
      <div className="flex gap-2">
        <Input
          aria-label="Målpris i kroner"
          inputMode="numeric"
          placeholder="Si fra under (kr)"
          value={v.target}
          onChange={(e) => setV({ ...v, target: e.target.value })}
        />
        <select
          aria-label="Hvor ofte prisen sjekkes"
          className="h-12 rounded-md border border-border bg-surface px-3"
          value={v.check_frequency}
          onChange={(e) => setV({ ...v, check_frequency: e.target.value as WishInput["check_frequency"] })}
        >
          <option value="daily">Sjekk hver dag</option>
          <option value="weekly">Sjekk hver uke</option>
          <option value="never">Ikke sjekk</option>
        </select>
      </div>
      <label className="flex items-center gap-3">
        <span className="shrink-0">Trengs innen</span>
        <Input type="date" className="h-12" value={v.needed_by} onChange={(e) => setV({ ...v, needed_by: e.target.value })} />
        {v.needed_by && (
          <button type="button" className="shrink-0 text-sm text-muted-foreground underline" onClick={() => setV({ ...v, needed_by: "" })}>
            Fjern
          </button>
        )}
      </label>
      {v.needed_by && (
        <p className="-mt-1 text-xs text-muted-foreground">
          Dere får en påminnelse en måned og en uke før, og prisen sjekkes hver dag den siste måneden.
        </p>
      )}
      <div className="flex gap-2" role="radiogroup" aria-label="Prioritet">
        {[1, 2, 3].map((p) => (
          <button
            type="button"
            key={p}
            role="radio"
            aria-checked={v.priority === p}
            onClick={() => setV({ ...v, priority: p })}
            className={`h-10 flex-1 rounded-md border text-sm ${v.priority === p ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
          >
            {PRIORITY[p]}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {claude
          ? "Appen leser prisen fra lenken. En gang i uken slår Claude opp prishistorikken på Prisjakt, så dere får vite om prisen faktisk er god."
          : "Appen leser prisen fra lenken. Når Claude er slått på, kan den også søke i norske nettbutikker."}
      </p>
      {error && <p className="text-sm text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy}>
          {busy ? (id ? "Lagrer …" : "Lagrer og finner pris …") : "Lagre"}
        </Button>
        <Button type="button" variant="outline" onClick={() => onDone()}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}

function NeededBy({ date }: { date: string }) {
  const left = daysUntil(todayInOslo(), date);
  return (
    <span className={left <= 14 ? "font-medium text-danger" : undefined}>
      Trengs innen {formatDay(date, { day: "numeric", month: "short" })} ({describeLeft(left)}) ·{" "}
    </span>
  );
}
