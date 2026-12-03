"use client";

import { useTransition } from "react";
import { deleteReceipt } from "./actions";

export function DeleteReceipt({ id }: { id: string }) {
  const [busy, start] = useTransition();
  return (
    <button className="w-full border-t border-border py-2 text-sm text-danger" disabled={busy} onClick={() => start(() => deleteReceipt(id))}>
      Slett kvitteringen
    </button>
  );
}
