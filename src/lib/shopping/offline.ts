/**
 * Keeps the shopping list usable without network: the last known items are cached on the
 * phone, and changes made offline are queued and sent when the connection is back.
 * Items get their id on the phone, so sending a change twice does no harm.
 */
export type QueuedOp =
  | { kind: "insert"; row: Record<string, unknown> & { id: string } }
  | { kind: "update"; id: string; patch: Record<string, unknown> }
  | { kind: "delete"; ids: string[] };

const QUEUE_KEY = "shopping-queue";
const itemsKey = (listId: string) => `shopping-items:${listId}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app still works online.
  }
}

export const loadQueue = () => read<QueuedOp[]>(QUEUE_KEY, []);
export const saveQueue = (ops: QueuedOp[]) => write(QUEUE_KEY, ops);
export const loadCachedItems = <T>(listId: string) => read<T[] | null>(itemsKey(listId), null);
export const cacheItems = (listId: string, items: unknown[]) => write(itemsKey(listId), items);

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
