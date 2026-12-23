/** Stops when something couldn't be saved, so the app never says "done" about it. The page shows a short message. */
export function must<T extends { error: { message: string } | null }>(res: T): T {
  if (res.error) throw new Error(`Kunne ikke lagre: ${res.error.message}`);
  return res;
}
