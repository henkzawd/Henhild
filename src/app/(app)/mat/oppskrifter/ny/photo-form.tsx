"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { Camera, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { importRecipeFromPhotos } from "../../actions";

const MAX_EDGE = 2000;
const MAX_TOTAL = 3_800_000; // the server accepts up to 4 MB per request

/** Phone photos are often 3–10 MB; shrink them to a size Claude reads well before uploading. */
async function shrink(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file; // e.g. a format the browser can't draw; let the server decide
  }
}

export function PhotoForm({ ai }: { ai: boolean }) {
  const [state, action, reading] = useActionState(importRecipeFromPhotos, null);
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [preparing, prepare] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (!ai) {
    return (
      <p className="rounded-md border border-border bg-surface p-4 text-sm text-muted-foreground">
        For å lese oppskrifter fra bilder må Claude være slått på i appen. Se{" "}
        <Link href="/innstillinger/claude" className="underline">
          Innstillinger → Claude
        </Link>
        .
      </p>
    );
  }

  function add(list: FileList | null) {
    if (!list?.length) return;
    setError(null);
    prepare(async () => {
      const shrunk = await Promise.all(Array.from(list).map(shrink));
      setPhotos((prev) => [...prev, ...shrunk.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, 5));
    });
  }

  const total = photos.reduce((sum, p) => sum + p.file.size, 0);
  const busy = reading || preparing;

  return (
    <form
      className="space-y-3"
      action={(form) => {
        if (total > MAX_TOTAL) {
          setError("Bildene er for store til sammen. Fjern ett av dem.");
          return;
        }
        form.delete("photos");
        for (const p of photos) form.append("photos", p.file);
        return action(form);
      }}
    >
      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((p, i) => (
            <div key={p.url} className="relative aspect-[3/4] overflow-hidden rounded-md border border-border">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={`Bilde ${i + 1}`} className="size-full object-cover" />
              <button
                type="button"
                aria-label="Fjern bildet"
                disabled={busy}
                onClick={() => setPhotos((prev) => prev.filter((x) => x !== p))}
                className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white"
              >
                <X className="size-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {photos.length < 5 && (
        <label className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-border bg-surface text-sm">
          <Camera className="size-4" />
          {preparing ? "Gjør klar bildet …" : photos.length ? "Legg til en side til" : "Ta bilde eller velg fra galleriet"}
          <input
            type="file"
            accept="image/*"
            multiple
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              add(e.currentTarget.files);
              e.currentTarget.value = "";
            }}
          />
        </label>
      )}

      {photos.length > 0 && (
        <Button type="submit" className="w-full" disabled={busy}>
          {reading ? "Claude leser oppskriften (inntil et minutt) …" : "Lag oppskrift fra bildet"}
        </Button>
      )}
      {(error || (state && !state.ok)) && <p className="text-sm text-danger">{error ?? (state && !state.ok ? state.error : "")}</p>}
    </form>
  );
}
