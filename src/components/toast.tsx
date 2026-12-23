"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

const EVENT = "app-toast";

/** A short message at the bottom of the screen, from anywhere in the app. */
export function showToast(text: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: text }));
}

export function Toast() {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = (e: Event) => {
      setText((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setText(null), 6000);
    };
    window.addEventListener(EVENT, show);
    return () => {
      window.removeEventListener(EVENT, show);
      clearTimeout(timer);
    };
  }, []);

  return (
    <div role="alert" className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] z-50 px-5">
      {text && (
        <div className="pointer-events-auto mx-auto flex max-w-md items-center gap-3 rounded-lg bg-primary px-4 py-3 text-sm text-primary-foreground shadow-lg">
          <span className="flex-1">{text}</span>
          <button type="button" aria-label="Lukk" onClick={() => setText(null)} className="-m-2 p-2">
            <X className="size-4" />
          </button>
        </div>
      )}
    </div>
  );
}
