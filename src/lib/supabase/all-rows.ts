/** Supabase returns at most this many rows per request, whatever the limit says. */
const PAGE = 1000;

/**
 * Reads everything a query matches, page by page. The query must have a fixed order (end with id), newest first
 * when max may cut something off.
 */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error?: unknown }>, max = 20_000): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data } = await page(from, Math.min(from + PAGE, max) - 1);
    const got = (data ?? []) as T[];
    rows.push(...got);
    if (got.length < PAGE) break;
  }
  return rows;
}
