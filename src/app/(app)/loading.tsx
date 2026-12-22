import { LogoLoader } from "@/components/logo-loader";

/** Shown the moment a page is tapped, while the server fetches its data. */
export default function Loading() {
  return (
    <div
      className="flex min-h-[calc(100dvh-env(safe-area-inset-bottom)-5rem)] items-center justify-center"
      role="status"
      aria-label="Laster"
    >
      <LogoLoader className="size-22" />
    </div>
  );
}
