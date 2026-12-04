"use client";

import { useTransition } from "react";
import { removeLocalEvent, unhideEvent } from "./actions";

export function UnhideButton({ id }: { id: string }) {
  const [busy, start] = useTransition();
  return (
    <button type="button" className="shrink-0 text-sm underline disabled:opacity-50" disabled={busy} onClick={() => start(() => unhideEvent(id))}>
      Vis igjen
    </button>
  );
}

export function RemoveLocalButton({ id }: { id: string }) {
  const [busy, start] = useTransition();
  return (
    <button type="button" className="shrink-0 text-sm underline disabled:opacity-50" disabled={busy} onClick={() => start(() => removeLocalEvent(id))}>
      Fjern
    </button>
  );
}
