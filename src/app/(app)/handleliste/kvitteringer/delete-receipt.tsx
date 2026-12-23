"use client";

import { useSafeTransition } from "@/components/safe-transition";
import { deleteReceipt } from "./actions";

export function DeleteReceipt({ id }: { id: string }) {
  const [busy, start] = useSafeTransition();
  return (
    <button className="w-full border-t border-border py-2 text-sm text-danger" disabled={busy} onClick={() => start(() => deleteReceipt(id))}>
      Slett kvitteringen
    </button>
  );
}
