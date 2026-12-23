"use client";

import { useRef, useState } from "react";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSafeTransition } from "@/components/safe-transition";
import { scanReceipt } from "./actions";

/** Shrinks the photo on the phone first, so it uploads quickly (a receipt is still readable at 2000 px). */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("bilde"))), "image/jpeg", 0.85));
}

export function ReceiptScanner() {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setMessage(null);
          start(async () => {
            let blob: Blob = file;
            try {
              blob = await shrink(file);
            } catch {
              // Use the original if the phone can't resize it.
            }
            const form = new FormData();
            form.append("photo", new File([blob], "kvittering.jpg", { type: blob.type || "image/jpeg" }));
            const res = await scanReceipt(form);
            setMessage(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
          });
        }}
      />
      <Button className="w-full" disabled={busy} onClick={() => input.current?.click()}>
        <Camera /> {busy ? "Leser kvitteringen …" : "Ta bilde av kvittering"}
      </Button>
      <p className="mt-2 text-xs text-muted-foreground">Skjermbilde av en digital kvittering (f.eks. fra Trumf eller Coop) fungerer også.</p>
      {message && <p className={`mt-2 text-sm ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>}
    </div>
  );
}
