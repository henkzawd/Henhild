/**
 * Keeps the shopping list usable without network: the last known items are cached on the
 * phone, and changes made offline are queued and sent when the connection is back.
 * Items get their id on the phone, so sending a change twice does no harm.
 */
export type QueuedOp =
  | { kind: "insert"; row: Record<string, unknown> & { id: string } }
  | { kind: "update"; id: string; patch: Record<string, unknown> }
  | { kind: "delete"; ids: string[] };

const PREFIX = "shopping-";
const QUEUE_KEY = `${PREFIX}queue`;
const itemsKey = (listId: string) => `${PREFIX}items:${listId}`;
// When the phone's storage is full or blocked, changes are kept here so they are still sent.
const memory = new Map<string, string>();

function read<T>(key: string, fallback: T): T {
  try {
    const raw = memory.get(key) ?? localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  const raw = JSON.stringify(value);
  try {
    localStorage.setItem(key, raw);
    memory.delete(key);
  } catch {
    memory.set(key, raw);
  }
}

export const loadQueue = () => read<QueuedOp[]>(QUEUE_KEY, []);
export const saveQueue = (ops: QueuedOp[]) => write(QUEUE_KEY, ops);

/** Takes a change off the queue once it is dealt with. The queue is read again: more may have been added, also in another tab. */
export function finish(op: QueuedOp) {
  const queue = loadQueue();
  const sent = JSON.stringify(op);
  const at = queue.findIndex((o) => JSON.stringify(o) === sent);
  if (at >= 0) saveQueue(queue.filter((_, i) => i !== at));
}

/** The list as this phone last saw it, and when. */
export function loadCachedItems<T>(listId: string): { savedAt: number; items: T[] } | null {
  const kept = read<{ savedAt?: number; items?: T[] } | null>(itemsKey(listId), null);
  return kept && typeof kept.savedAt === "number" && Array.isArray(kept.items) ? { savedAt: kept.savedAt, items: kept.items } : null;
}
export const cacheItems = (listId: string, items: unknown[], savedAt = Date.now()) => write(itemsKey(listId), { savedAt, items });

/** Removes everything about the list from the phone (when logging out). */
export function forgetShopping() {
  memory.clear();
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  } catch {
    // Blocked storage has nothing to remove.
  }
}

/**
 * What to do with a change after trying to send it. No answer or a server that is down: keep it and try again.
 * Not signed in any more: keep it until they are. Anything else is a real no, which trying again won't help.
 */
export function outcomeOf(status: number, failed: boolean): "saved" | "retry" | "login" | "refused" {
  if (!failed) return "saved";
  if (status === 401) return "login";
  if (!status || status >= 500 || status === 408 || status === 429) return "retry";
  return "refused";
}

/** Whether news about a row is older than what this phone has already saved to it. */
export function isOldNews(updatedAt: string | undefined, saved: string | undefined) {
  return !!updatedAt && !!saved && Date.parse(updatedAt) < Date.parse(saved);
}

export function applyOp<T extends { id: string }>(items: T[], op: QueuedOp): T[] {
  switch (op.kind) {
    case "insert":
      return items.some((i) => i.id === op.row.id)
        ? items.map((i) => (i.id === op.row.id ? ({ ...i, ...op.row } as T) : i))
        : [...items, op.row as unknown as T];
    case "update":
      return items.map((i) => (i.id === op.id ? ({ ...i, ...op.patch } as T) : i));
    case "delete":
      return items.filter((i) => !op.ids.includes(i.id));
  }
}
