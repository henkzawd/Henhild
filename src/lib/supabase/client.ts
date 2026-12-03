import { createBrowserClient } from "@supabase/ssr";
import { supabaseOrigin } from "./url";

export function createClient() {
  return createBrowserClient(
    supabaseOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL)!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
}
