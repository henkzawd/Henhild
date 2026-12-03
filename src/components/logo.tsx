/** "3. skift" mark: a circle in three arcs; the third arc (the third shift) in the accent colour. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="12 12 76 76" aria-hidden className={className}>
      <g fill="none" strokeWidth="7.5" strokeLinecap="round">
        <path d="M50 18 A32 32 0 0 1 77.7 66" stroke="currentColor" />
        <path d="M71 76.5 A32 32 0 0 1 24.5 69" stroke="currentColor" />
        <path d="M20 58 A32 32 0 0 1 39 19.9" className="stroke-accent" />
      </g>
    </svg>
  );
}
