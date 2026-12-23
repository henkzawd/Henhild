"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ReceiptText,
  Repeat,
  Check,
  ChevronDown,
  CloudOff,
  ExternalLink,
  Minus,
  MoreHorizontal,
  Plus,
  RotateCcw,
  ShoppingCart,
  Trash2,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { formatQuantity } from "@/lib/recipes/servings";
import { categorize } from "@/lib/shopping/categorize";
import { itemKey, looksLikeSentence, odaSearchUrl, parseQuickInput } from "@/lib/shopping/parse-input";
import { useQuickAdd } from "../quick-add";
import { addFastOrderByName } from "../quick-actions";
import {
  applyOp,
  cacheItems,
  finish,
  isOldNews,
  loadCachedItems,
  loadQueue,
  outcomeOf,
  saveQueue,
  type QueuedOp,
} from "@/lib/shopping/offline";
import { WeekSteps } from "@/components/week-steps";
import { OdaHelp, OrderBar, OrderDone, type OrderInfo } from "./order-bar";
import { useWeekSum, WeekSum, type WeekInfo } from "./week-sum";
import { addFixedNow, makeFixed } from "./week-actions";
import { RunningLowList, type RunningLowItem } from "./snart-tomt/running-low-list";
import { showToast } from "@/components/toast";
import { useWakeLock } from "@/components/use-wake-lock";
import { cn } from "@/lib/utils";
import { useSafeTransition } from "@/components/safe-transition";
import {
  applyTemplate,
  archiveList,
  createList,
  deleteTemplate,
  renameList,
  saveTemplate,
  type ActionResult,
} from "./actions";

export type Item = {
  id: string;
  list_id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  note: string | null;
  optional: boolean;
  alternatives: string | null;
  source: string;
  checked: boolean;
  checked_at: string | null;
  created_at: string;
  /** Set once it was part of an order marked "Bestilt": then it is off the list. */
  order_id?: string | null;
  fixed?: boolean;
  updated_at?: string;
};
export type ListInfo = { id: string; name: string };
type Category = { slug: string; name: string; store_order: number };
type Suggestion = { name: string; category: string };

type Props = {
  lists: ListInfo[];
  activeList: ListInfo;
  isMainList: boolean;
  initialItems: Item[];
  /** When the server read them, so a newer copy on the phone isn't overwritten by an old page. */
  loadedAt: number;
  categories: Category[];
  suggestions: Suggestion[];
  again: Suggestion[];
  runningLow?: RunningLowItem[];
  templates: { id: string; name: string }[];
  ai?: boolean;
  week: WeekInfo;
  order: OrderInfo;
  /** The menu for the week is approved and not ordered yet. */
  menuReady: boolean;
  /** Fixed items that are due but not on the list, in a week without an approved menu. */
  fixedWaiting: number;
  /** Names of saved fast orders ("Grønn smoothie"): typing one adds its ingredients. */
  fastOrders?: string[];
};

/** Marks a saved fast order among the autocomplete suggestions. */
const FAST = "__fast";

const COLUMNS =
  "id, list_id, name, quantity, unit, category, note, optional, alternatives, source, checked, checked_at, created_at, order_id, fixed, updated_at";

/** What a change was about, for telling that it couldn't be saved. */
function nameOf(op: QueuedOp, items: Item[]) {
  if (op.kind === "insert") return String(op.row.name);
  const ids = op.kind === "update" ? [op.id] : op.ids;
  return items.find((i) => ids.includes(i.id))?.name ?? null;
}

export function ShoppingList(props: Props) {
  const { activeList, categories } = props;
  const listId = activeList.id;
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [items, setItems] = useState<Item[]>(props.initialItems);
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(0);
  const [store, setStore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showChecked, setShowChecked] = useState(false);
  /** Why changes are still waiting although the phone says it is online. */
  const [waiting, setWaiting] = useState<"retry" | "login" | null>(null);
  const flushing = useRef<Promise<void> | null>(null);
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; tries: number }>({ tries: 0 });
  /** When this phone last saved each row, and how many times it has saved anything. */
  const saved = useRef({ at: new Map<string, string>(), count: 0 });
  const shown = useRef(items);
  useEffect(() => {
    shown.current = items;
  }, [items]);

  const refetch = useCallback(async () => {
    for (let round = 0; round < 3; round++) {
      const before = saved.current.count;
      const { data, error } = await supabase.from("shopping_items").select(COLUMNS).eq("list_id", listId).is("order_id", null).order("created_at");
      if (error || !data) return;
      // Something was saved while this was read, so it may be the list from before. Read again.
      if (saved.current.count !== before && round < 2) continue;
      // Changes not yet sent still apply on top of what the server knows.
      return setItems(loadQueue().reduce(applyOp, data as Item[]));
    }
  }, [supabase, listId]);

  // One at a time; whoever asks while it is running waits for the same round.
  const flush = useCallback(() => {
    clearTimeout(retry.current.timer);
    flushing.current ??= (async () => {
      let refused: string | null | undefined;
      let problem: "retry" | "login" | null = null;
      let renewed = false;
      for (let op = loadQueue()[0]; op; op = loadQueue()[0]) {
        const table = supabase.from("shopping_items");
        const { data, error, status } = await (op.kind === "insert"
          ? table.upsert(op.row).select("id, updated_at")
          : op.kind === "update"
            ? table.update(op.patch).eq("id", op.id).select("id, updated_at")
            : table.delete().in("id", op.ids).select("id, updated_at"));
        const outcome = outcomeOf(status, !!error);
        if (outcome === "login" && !renewed) {
          // The sign-in may only have gone stale while the phone was asleep.
          renewed = true;
          const { data: auth, error: authError } = await supabase.auth.refreshSession();
          if (auth.session) continue;
          problem = authError && outcomeOf(authError.status ?? 0, true) === "retry" ? "retry" : "login";
          break;
        }
        if (outcome === "retry" || outcome === "login") {
          problem = outcome;
          break;
        }
        if (outcome === "refused") {
          console.error("Shopping list change refused", status, error?.message);
          refused = nameOf(op, shown.current);
        } else {
          saved.current.count++;
          for (const row of data ?? []) saved.current.at.set(row.id as string, row.updated_at as string);
        }
        finish(op);
      }
      setPending(loadQueue().length);
      setWaiting(problem);
      if (refused !== undefined) {
        showToast(refused ? `«${refused}» ble ikke lagret. Se over listen og prøv igjen.` : "En endring ble ikke lagret. Se over listen og prøv igjen.");
        void refetch();
      }
      if (problem === "retry") {
        // Bad coverage: a few seconds at first, then once a minute.
        const delay = Math.min(60_000, 2_000 * 2 ** retry.current.tries++);
        retry.current.timer = setTimeout(() => void flushRef.current(), delay);
      } else retry.current.tries = 0;
    })()
      .catch((err) => console.error(err))
      .finally(() => {
        flushing.current = null;
      });
    return flushing.current;
  }, [supabase, refetch]);
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  const run = useCallback(
    (op: QueuedOp) => {
      setItems((current) => applyOp(current, op));
      const queue = [...loadQueue(), op];
      saveQueue(queue);
      setPending(queue.length);
      // Also right after a round that was just ending, so nothing waits for the next tap.
      void flush().then(() => {
        if (loadQueue().length && !retry.current.tries) void flushRef.current();
      });
    },
    [flush],
  );

  // Start-up: the phone's own copy when it is newer, send queued changes, listen for the other phone.
  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      void flush().then(refetch);
    };
    const goOffline = () => setOnline(false);
    const onVisible = () => document.visibilityState === "visible" && navigator.onLine && void flush().then(refetch);

    const kept = loadCachedItems<Item>(listId);
    queueMicrotask(() => {
      if (!navigator.onLine) setOnline(false);
      setItems(loadQueue().reduce(applyOp, kept && kept.savedAt > props.loadedAt ? kept.items : props.initialItems));
      setPending(loadQueue().length);
    });
    if (navigator.onLine) void flush().then(refetch);

    const channel = supabase
      .channel(`shopping-${listId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "shopping_items" }, (payload) => {
        if (payload.eventType === "DELETE") {
          const id = (payload.old as Partial<Item>).id;
          setItems((current) => current.filter((i) => i.id !== id));
          return;
        }
        const row = payload.new as Item;
        if (row.list_id !== listId) return;
        if (row.order_id) return setItems((current) => current.filter((i) => i.id !== row.id));
        // An echo of an earlier tap must not undo the later ones.
        if (isOldNews(row.updated_at, saved.current.at.get(row.id))) return;
        const waitingOps = loadQueue();
        setItems((current) => {
          const next = current.some((i) => i.id === row.id) ? current.map((i) => (i.id === row.id ? row : i)) : [...current, row];
          return waitingOps.reduce(applyOp, next);
        });
      })
      .subscribe();

    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", onVisible);
    const retrying = retry.current;
    return () => {
      clearTimeout(retrying.timer);
      void supabase.removeChannel(channel);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, listId, flush, refetch]);

  // Keep a copy on the phone for offline use. After the start-up above, which reads the previous copy.
  useEffect(() => cacheItems(listId, items, items === props.initialItems ? props.loadedAt : undefined), [listId, items, props.initialItems, props.loadedAt]);

  // And the page itself, so the list opens in a shop without coverage.
  useEffect(() => {
    if (navigator.onLine) navigator.serviceWorker?.controller?.postMessage({ type: "keep-page", url: "/handleliste" });
  }, []);

  // Keep the screen on while shopping, also after a look at another app.
  useWakeLock(store);

  const knownCategory = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of props.suggestions) map.set(s.name.toLowerCase(), s.category);
    return map;
  }, [props.suggestions]);

  const quick = useQuickAdd();
  const fastOrders = props.fastOrders ?? [];

  function addText(text: string) {
    if (props.isMainList && online) {
      // "grønn smoothie" or "2 grønn smoothie": the saved order's ingredients.
      const name = text.trim().replace(/^\d+\s*(?:porsjon(?:er)?\s+)?/i, "").toLowerCase();
      if (fastOrders.some((o) => o.toLowerCase() === name)) {
        addFastOrderByName(text).then(
          (res) => (res.ok ? quick.show(res.message) : quick.show("Fikk ikke lagt til varene. Prøv igjen.", false)),
          () => showToast(`Fikk ikke lagt til «${text.trim()}». Sjekk nettet og prøv igjen.`),
        );
        return;
      }
      // A whole message ("Trenger grønn smoothie til helgen. Spinat, eple …") goes to Claude instead of being split up.
      if (props.ai && looksLikeSentence(text)) {
        quick.send(text);
        return;
      }
    }
    for (const parsed of parseQuickInput(text)) {
      const existing = items.find((i) => !i.checked && itemKey(i.name, i.unit) === itemKey(parsed.name, parsed.unit));
      if (existing) {
        const patch: Partial<Item> = { optional: false };
        if (existing.quantity !== null && parsed.quantity !== null) patch.quantity = existing.quantity + parsed.quantity;
        else if (parsed.quantity !== null) patch.quantity = parsed.quantity;
        run({ kind: "update", id: existing.id, patch });
        continue;
      }
      const row: Item = {
        id: crypto.randomUUID(),
        list_id: listId,
        name: parsed.name,
        quantity: parsed.quantity,
        unit: parsed.unit,
        category: knownCategory.get(parsed.name.toLowerCase()) ?? parsed.category ?? categorize(parsed.name),
        note: null,
        optional: false,
        alternatives: null,
        source: "app",
        checked: false,
        checked_at: null,
        created_at: new Date().toISOString(),
      };
      run({ kind: "insert", row });
    }
  }

  const toggle = (item: Item) =>
    run({ kind: "update", id: item.id, patch: { checked: !item.checked, checked_at: item.checked ? null : new Date().toISOString() } });

  const open = useMemo(() => items.filter((i) => !i.checked && !i.optional), [items]);
  const sum = useWeekSum(props.week, open, props.isMainList && !!props.ai && online);
  const optional = items.filter((i) => !i.checked && i.optional);
  const checked = items
    .filter((i) => i.checked)
    .sort((a, b) => (b.checked_at ?? "").localeCompare(a.checked_at ?? ""));
  const onList = new Set(items.filter((i) => !i.checked).map((i) => i.name.toLowerCase()));
  const runningLow = (props.runningLow ?? []).filter((i) => !onList.has(i.key));
  const again = props.again.filter((s) => !onList.has(s.name.toLowerCase()) && !runningLow.some((i) => i.key === s.name.toLowerCase()));

  const grouped = categories
    .map((c) => ({ ...c, items: open.filter((i) => i.category === c.slug) }))
    .filter((g) => g.items.length > 0);
  const uncategorized = open.filter((i) => !categories.some((c) => c.slug === i.category));
  if (uncategorized.length) grouped.push({ slug: "annet", name: "Annet", store_order: 999, items: uncategorized });

  const reload = () => {
    router.refresh();
    void refetch();
  };

  const rowProps = {
    categories,
    canFix: props.isMainList && online,
    store,
    openId,
    setOpenId,
    toggle,
    update: (id: string, patch: Partial<Item>) => run({ kind: "update", id, patch }),
    remove: (id: string) => run({ kind: "delete", ids: [id] }),
  };

  return (
    <div className={cn("pb-10", store && "text-lg")}>
      <header className="flex items-end justify-between gap-4 px-5 pb-3 pt-[calc(env(safe-area-inset-top)+1.5rem)]">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">
            {open.length === 0 ? "Ingenting igjen" : `${open.length} ${open.length === 1 ? "vare" : "varer"} igjen`}
          </p>
          <h1 className="truncate text-3xl font-medium">{store ? "I butikken" : activeList.name}</h1>
        </div>
        <div className="flex shrink-0 gap-2">
          {!store && (
            <Link
              href="/handleliste/faste"
              aria-label="Faste bestillinger"
              className="grid size-10 place-items-center rounded-md border border-border bg-surface"
            >
              <Repeat className="size-5" strokeWidth={1.5} />
            </Link>
          )}
          {!store && (
            <Link
              href="/handleliste/kvitteringer"
              aria-label="Kvitteringer"
              className="grid size-10 place-items-center rounded-md border border-border bg-surface"
            >
              <ReceiptText className="size-5" strokeWidth={1.5} />
            </Link>
          )}
          <Button variant={store ? "primary" : "outline"} size="sm" onClick={() => setStore(!store)} aria-pressed={store}>
            <ShoppingCart /> {store ? "Ferdig" : "I butikken"}
          </Button>
        </div>
      </header>

      {!store && props.lists.length > 0 && <ListTabs lists={props.lists} activeId={listId} />}

      {!store && props.isMainList && props.menuReady && open.length > 0 && (
        <div className="mb-3 px-5">
          <WeekSteps step={2} />
        </div>
      )}
      {!store && props.isMainList && props.order.last && <OrderDone order={props.order.last} left={open.length} onChanged={reload} />}
      {!store && props.isMainList && (
        <WeekSum
          week={props.week}
          sum={sum}
          listId={listId}
          ai={!!props.ai && online}
          onDrop={(id) => rowProps.remove(id)}
          onSwap={(id, to) => {
            rowProps.remove(id);
            addText(to);
          }}
        />
      )}

      {!online && (
        <p className="mx-5 mb-3 flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          <CloudOff className="size-4 shrink-0" />
          Uten nett. {pending > 0 ? `${pending} ${pending === 1 ? "endring" : "endringer"} sendes` : "Endringer sendes"} når dere er på nett igjen.
        </p>
      )}

      {online && waiting && pending > 0 && (
        <p role="status" className="mx-5 mb-3 flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          <CloudOff className="size-4 shrink-0" />
          {waiting === "login" ? (
            <span>
              {pending} {pending === 1 ? "endring er" : "endringer er"} ikke lagret ennå.{" "}
              <a href="/logg-inn" className="underline">
                Logg inn på nytt
              </a>
              , så sendes de.
            </span>
          ) : (
            `Dårlig kontakt. ${pending} ${pending === 1 ? "endring" : "endringer"} er tatt vare på og sendes snart.`
          )}
        </p>
      )}

      <AddField
        onAdd={addText}
        suggestions={props.isMainList ? [...fastOrders.map((name) => ({ name, category: FAST })), ...props.suggestions] : props.suggestions}
        compact={store}
      />
      <div className="px-5">{quick.status}</div>

      {!store && props.fixedWaiting > 0 && (
        <p className="mt-3 px-5 text-sm text-muted-foreground">
          {props.fixedWaiting} {props.fixedWaiting === 1 ? "fast vare" : "faste varer"} kommer på lista når menyen er godkjent.{" "}
          <button type="button" className="underline" onClick={() => {
              addFixedNow().then(reload, () => showToast("Fikk ikke kontakt. Sjekk nettet og prøv igjen."));
            }}>
            Legg til nå
          </button>
        </p>
      )}

      {!store && again.length > 0 && (
        <section className="mt-3 px-5">
          <h2 className="mb-2 text-sm text-muted-foreground">Legg til igjen</h2>
          <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
            {again.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => addText(s.name)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface px-3 py-1.5 text-sm active:bg-muted"
              >
                <Plus className="size-3.5" /> {s.name}
              </button>
            ))}
          </div>
        </section>
      )}

      {!store && runningLow.length > 0 && (
        <div className="mt-4 px-5">
          <RunningLowList items={runningLow} onAdd={(name) => addText(name)} />
        </div>
      )}

      {open.length === 0 && optional.length === 0 && checked.length === 0 && (
        <p className="px-5 pt-10 text-center text-muted-foreground">
          Listen er tom. Skriv inn varer over, for eksempel «melk, 2 brød og 500 g kjøttdeig».
        </p>
      )}

      <div className="mt-5 space-y-5 px-5">
        {grouped.map((g) => (
          <section key={g.slug}>
            <h2 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.name}</h2>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {g.items.map((item) => (
                <Row key={item.id} item={item} {...rowProps} />
              ))}
            </ul>
          </section>
        ))}

        {optional.length > 0 && (
          <section>
            <h2 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Kan droppes</h2>
            <p className="mb-2 text-sm text-muted-foreground">Har dere dette fra før? Trykk + for å legge det i lista.</p>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-dashed border-border">
              {optional.map((item) => (
                <li key={item.id} className="flex min-h-12 items-center gap-3 px-4 py-2 text-muted-foreground">
                  <span className="min-w-0 flex-1">
                    {item.name}
                    {item.quantity !== null && <span className="ml-2 text-sm">{formatQuantity(item.quantity, item.unit)}</span>}
                    {item.note && <span className="block text-xs">{item.note}</span>}
                  </span>
                  <IconButton label={`Legg ${item.name} i lista`} onClick={() => rowProps.update(item.id, { optional: false })}>
                    <Plus />
                  </IconButton>
                  <IconButton label={`Fjern ${item.name}`} onClick={() => rowProps.remove(item.id)}>
                    <X />
                  </IconButton>
                </li>
              ))}
            </ul>
          </section>
        )}

        {checked.length > 0 && (
          <section>
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowChecked(!showChecked)}
                className="flex items-center gap-1 py-2 text-sm text-muted-foreground"
                aria-expanded={showChecked}
              >
                <ChevronDown className={cn("size-4 transition-transform", !showChecked && "-rotate-90")} />I kurven ({checked.length})
              </button>
              <button
                type="button"
                className="py-2 text-sm text-muted-foreground underline"
                onClick={() => run({ kind: "delete", ids: checked.map((i) => i.id) })}
              >
                Tøm kurven
              </button>
            </div>
            {showChecked && (
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {checked.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => toggle(item)}
                      className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left text-muted-foreground"
                    >
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                        <Check className="size-4" />
                      </span>
                      <span className="flex-1 line-through">{item.name}</span>
                      <RotateCcw className="size-4" aria-label="Angre" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {!store && props.isMainList && online && (
        <OrderBar estimate={sum.total} count={sum.lines.length} order={props.order} beforeOrder={async () => {
            await flush();
            // Never mark an order while something on the list hasn't been saved.
            if (loadQueue().length) throw new Error("Endringer på listen er ikke sendt");
          }} onChanged={reload} />
      )}
      {!store && props.isMainList && open.length > 0 && <OdaHelp />}

      {!store && (
        <ListTools
          listId={listId}
          listName={activeList.name}
          isMainList={props.isMainList}
          templates={props.templates}
          onChanged={reload}
        />
      )}
    </div>
  );
}

function ListTabs({ lists, activeId }: { lists: ListInfo[]; activeId: string }) {
  return (
    <nav aria-label="Lister" className="-mt-1 mb-3 flex gap-2 overflow-x-auto px-5 pb-1">
      {lists.map((l, i) => (
        <Link
          key={l.id}
          href={i === 0 ? "/handleliste" : `/handleliste?liste=${l.id}`}
          className={cn(
            "shrink-0 rounded-full px-3 py-1.5 text-sm",
            l.id === activeId ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
          )}
          aria-current={l.id === activeId ? "page" : undefined}
        >
          {l.name}
        </Link>
      ))}
    </nav>
  );
}

function AddField({
  onAdd,
  suggestions,
  compact,
}: {
  onAdd: (text: string) => void;
  suggestions: Suggestion[];
  compact: boolean;
}) {
  const [text, setText] = useState("");
  // Autocomplete works on the last thing typed after a comma.
  const last = text.split(/,|\s+og\s+/i).pop()?.trim().toLowerCase() ?? "";
  const matches =
    last.length >= 2
      ? suggestions
          .filter((s) => s.name.toLowerCase().startsWith(last) && s.name.toLowerCase() !== last)
          .slice(0, 5)
      : [];

  function submit(value = text) {
    if (!value.trim()) return;
    onAdd(value);
    setText("");
  }

  return (
    <div className="sticky top-0 z-10 bg-background/95 px-5 py-2 backdrop-blur">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex gap-2"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={compact ? "Legg til …" : "Legg til, f.eks. «melk, 2 brød»"}
          enterKeyHint="done"
          autoCapitalize="sentences"
          autoComplete="off"
          aria-label="Legg til varer"
          className="h-12 min-w-0 flex-1 rounded-md border border-border bg-surface px-4 text-base placeholder:text-muted-foreground focus:border-accent focus:outline-none"
        />
        <Button type="submit" size="icon" className="rounded-md" aria-label="Legg til" disabled={!text.trim()}>
          <Plus />
        </Button>
      </form>
      {matches.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {matches.map((m) => (
            <button
              key={m.name}
              type="button"
              className="rounded-full bg-accent-soft px-3 py-1.5 text-sm"
              onClick={() => submit(text.slice(0, text.length - last.length) + m.name)}
            >
              {m.name}
              {m.category === FAST && <span className="text-muted-foreground"> · fast</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Swipe right to tick off: the row follows the finger, and past 90 px it counts. */
function useSwipe(onSwipe: () => void) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number; locked: "x" | "y" | null } | null>(null);
  const moved = useRef(false);
  const handlers = {
    // A sideways drag must not also count as a tap on the row.
    onClickCapture: (e: React.MouseEvent) => {
      if (!moved.current) return;
      moved.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      startRef.current = { x: e.clientX, y: e.clientY, locked: null };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = startRef.current;
      if (!s) return;
      const mx = e.clientX - s.x;
      const my = e.clientY - s.y;
      if (!s.locked && (Math.abs(mx) > 8 || Math.abs(my) > 8)) {
        s.locked = Math.abs(mx) > Math.abs(my) ? "x" : "y";
        // Keep getting moves even if the finger slides off the row.
        if (s.locked === "x") (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      }
      if (s.locked !== "x") return;
      setDragging(true);
      setDx(Math.max(0, Math.min(mx, 160)));
    },
    onPointerUp: () => {
      moved.current = startRef.current?.locked === "x";
      if (moved.current) setTimeout(() => (moved.current = false), 400);
      const done = startRef.current?.locked === "x" && dx > 90;
      startRef.current = null;
      setDragging(false);
      setDx(0);
      if (done) onSwipe();
    },
    onPointerCancel: () => {
      startRef.current = null;
      setDragging(false);
      setDx(0);
    },
  };
  return { dx, dragging, handlers };
}

function Row({
  item,
  categories,
  canFix,
  store,
  openId,
  setOpenId,
  toggle,
  update,
  remove,
}: {
  item: Item;
  categories: Category[];
  canFix: boolean;
  store: boolean;
  openId: string | null;
  setOpenId: (id: string | null) => void;
  toggle: (item: Item) => void;
  update: (id: string, patch: Partial<Item>) => void;
  remove: (id: string) => void;
}) {
  const isOpen = openId === item.id;
  const step = item.unit === "g" || item.unit === "ml" ? 100 : item.unit === "dl" ? 1 : 1;
  const swipe = useSwipe(() => toggle(item));
  return (
    <li className="relative overflow-hidden">
      <div
        aria-hidden
        className="absolute inset-y-0 left-0 flex items-center bg-success/15 pl-5 text-success"
        style={{ width: Math.max(0, swipe.dx) }}
      >
        {swipe.dx > 40 && <Check className="size-5" />}
      </div>
      <div
        {...swipe.handlers}
        style={{ transform: swipe.dx ? `translateX(${swipe.dx}px)` : undefined, touchAction: "pan-y" }}
        className={cn("relative flex items-center gap-3 bg-surface px-4", !swipe.dragging && "transition-transform", store ? "min-h-16" : "min-h-14")}
      >
        <button
          type="button"
          onClick={() => toggle(item)}
          className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
          aria-label={`Huk av ${item.name}`}
        >
          <span className={cn("shrink-0 rounded-full border-2 border-border", store ? "size-7" : "size-6")} />
          <span className="min-w-0 flex-1">
            <span className="block">
              {item.name}
              {item.quantity !== null && (
                <span className="ml-2 text-muted-foreground tabular-nums">{formatQuantity(item.quantity, item.unit)}</span>
              )}
            </span>
            {(item.alternatives || item.note) && !store && (
              <span className="block truncate text-xs text-muted-foreground">
                {[item.alternatives, item.note].filter(Boolean).join(" · ")}
              </span>
            )}
            {item.alternatives && store && <span className="block text-sm text-muted-foreground">{item.alternatives}</span>}
          </span>
        </button>
        {!store && (
          <IconButton label={`Mer om ${item.name}`} onClick={() => setOpenId(isOpen ? null : item.id)}>
            <MoreHorizontal />
          </IconButton>
        )}
      </div>
      {isOpen && (
        <div className="space-y-3 border-t border-border bg-muted/40 px-4 py-3 text-sm">
          <div className="flex items-center gap-3">
            <span className="w-20 text-muted-foreground">Antall</span>
            <IconButton
              label="Færre"
              onClick={() => update(item.id, { quantity: item.quantity && item.quantity - step > 0 ? item.quantity - step : null })}
            >
              <Minus />
            </IconButton>
            <span className="min-w-16 text-center tabular-nums">{formatQuantity(item.quantity, item.unit) || "–"}</span>
            <IconButton label="Flere" onClick={() => update(item.id, { quantity: (item.quantity ?? 0) + step })}>
              <Plus />
            </IconButton>
          </div>
          <label className="flex items-center gap-3">
            <span className="w-20 text-muted-foreground">Avdeling</span>
            <select
              value={item.category}
              onChange={(e) => update(item.id, { category: e.target.value })}
              className="h-10 flex-1 rounded-md border border-border bg-surface px-2"
            >
              {categories.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <a
              href={odaSearchUrl(item.name)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-3"
            >
              <ExternalLink className="size-4" /> Søk i Oda
            </a>
            {canFix && !item.fixed && (
              <button
                type="button"
                onClick={() => {
                  update(item.id, { fixed: true });
                  const failed = () => {
                    update(item.id, { fixed: false });
                    showToast(`Fikk ikke gjort «${item.name}» til fast vare. Prøv igjen.`);
                  };
                  makeFixed(item.name, item.quantity, item.unit).then((res) => !res.ok && failed(), failed);
                }}
                className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-3"
              >
                <Repeat className="size-4" /> Gjør til fast vare
              </button>
            )}
            {canFix && item.fixed && (
              <Link href="/handleliste/snart-tomt" className="inline-flex h-10 items-center gap-2 px-1 text-muted-foreground underline">
                Fast vare, hver uke eller sjeldnere
              </Link>
            )}
            <button
              type="button"
              onClick={() => update(item.id, { optional: true })}
              className="inline-flex h-10 items-center rounded-md border border-border bg-surface px-3"
            >
              Kan droppes
            </button>
            <button
              type="button"
              onClick={() => remove(item.id)}
              className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-danger"
            >
              <Trash2 className="size-4" /> Fjern
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-muted [&_svg]:size-4"
    >
      {children}
    </button>
  );
}

function ListTools({
  listId,
  listName,
  isMainList,
  templates,
  onChanged,
}: {
  listId: string;
  listName: string;
  isMainList: boolean;
  templates: { id: string; name: string }[];
  onChanged: () => void;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  function act(action: () => Promise<ActionResult>, after?: (res: ActionResult) => void) {
    start(async () => {
      const res = await action();
      setMessage(res.ok ? (res.message ?? null) : res.error);
      if (res.ok) {
        onChanged();
        after?.(res);
      }
    });
  }

  function ask(question: string, fallback = "") {
    const answer = window.prompt(question, fallback);
    return answer?.trim() || null;
  }

  return (
    <details className="mx-5 mt-8 rounded-lg border border-border bg-surface">
      <summary className="cursor-pointer list-none px-4 py-3 text-sm text-muted-foreground">Maler og lister</summary>
      <div className="space-y-4 border-t border-border px-4 py-4 text-sm">
        <div>
          <p className="mb-2 font-medium">Maler</p>
          {templates.length === 0 && <p className="text-muted-foreground">Ingen maler ennå.</p>}
          <ul className="space-y-1">
            {templates.map((t) => (
              <li key={t.id} className="flex items-center gap-2">
                <Button variant="secondary" size="sm" className="flex-1 justify-start" disabled={busy} onClick={() => act(() => applyTemplate(t.id, listId))}>
                  <Plus /> {t.name}
                </Button>
                <IconButton label={`Slett malen ${t.name}`} onClick={() => confirm(`Slette malen «${t.name}»?`) && act(() => deleteTemplate(t.id))}>
                  <Trash2 />
                </IconButton>
              </li>
            ))}
          </ul>
          <Button
            variant="outline"
            size="sm"
            className="mt-2 w-full"
            disabled={busy}
            onClick={() => {
              const name = ask("Navn på malen (lagrer det som står på lista nå):", "Ukeshandel");
              if (name) act(() => saveTemplate(listId, name));
            }}
          >
            Lagre lista som mal
          </Button>
        </div>
        <div>
          <p className="mb-2 font-medium">Lister</p>
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                const name = ask("Navn på den nye lista:", "Apotek");
                if (name) act(() => createList(name), (res) => res.ok && res.id && router.push(`/handleliste?liste=${res.id}`));
              }}
            >
              Ny liste
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                const name = ask("Nytt navn:", listName);
                if (name) act(() => renameList(listId, name));
              }}
            >
              Gi nytt navn
            </Button>
            {!isMainList && (
              <Button
                variant="ghost"
                size="sm"
                className="col-span-2 text-danger"
                disabled={busy}
                onClick={() => confirm(`Slette lista «${listName}»?`) && act(() => archiveList(listId), () => router.push("/handleliste"))}
              >
                Slett denne lista
              </Button>
            )}
          </div>
        </div>
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
