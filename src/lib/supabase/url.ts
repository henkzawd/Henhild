/**
 * The Supabase project URL without any path. People often copy the "API URL"
 * (https://xyz.supabase.co/rest/v1/) instead of the project URL; keep only the origin.
 */
export function supabaseOrigin(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return raw.trim();
  }
}
