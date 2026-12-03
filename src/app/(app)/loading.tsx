/** Shown the moment a page is tapped, while the server fetches its data. */
export default function Loading() {
  return (
    <div className="animate-pulse px-5 pb-10" aria-busy="true" aria-label="Laster">
      <div className="pb-4 pt-[calc(env(safe-area-inset-top)+1.5rem)]">
        <div className="h-4 w-24 rounded bg-muted" />
        <div className="mt-2 h-8 w-44 rounded bg-muted" />
      </div>
      <div className="space-y-3">
        <div className="h-12 rounded-lg bg-muted" />
        <div className="h-24 rounded-lg bg-muted" />
        <div className="h-24 rounded-lg bg-muted" />
        <div className="h-16 rounded-lg bg-muted" />
      </div>
    </div>
  );
}
