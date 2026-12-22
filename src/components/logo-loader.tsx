/**
 * The "3. skift" mark while something loads: the three arcs contract, swap places and stretch out again.
 * The motion lives in globals.css (.logo-loader). At rest it looks like <Logo />.
 */
export function LogoLoader({ className }: { className?: string }) {
  return (
    <svg viewBox="12 12 76 76" aria-hidden className={`logo-loader ${className ?? ""}`}>
      <g fill="none" strokeWidth="7.5" strokeLinecap="round">
        <circle cx="50" cy="50" r="32" pathLength="360" stroke="currentColor" />
        <circle cx="50" cy="50" r="32" pathLength="360" stroke="currentColor" />
        <circle cx="50" cy="50" r="32" pathLength="360" className="stroke-accent" />
      </g>
    </svg>
  );
}
