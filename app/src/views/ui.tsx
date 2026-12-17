/** Small shared view parts: buttons, badges, the progress bar. Tailwind on the theme tokens only. */
import type { ReactNode } from "react";

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

const VARIANTS = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "border border-border bg-secondary text-secondary-foreground hover:bg-secondary/80",
  danger: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
} as const;

export function Button({
  variant = "secondary",
  size = "md",
  disabled = false,
  onClick,
  title,
  children,
}: {
  variant?: keyof typeof VARIANTS;
  /** sm: a compact button for dense tool rows. */
  size?: "md" | "sm";
  disabled?: boolean;
  onClick: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={`${BUTTON} ${VARIANTS[variant]} ${size === "sm" ? "!gap-1 !px-2 !py-1 !text-xs" : ""}`}
    >
      {children}
    </button>
  );
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

const TONES: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-primary/15 text-primary",
  success: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  warning: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  danger: "bg-destructive/15 text-destructive",
};

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

/** `value` 0..1. */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 1000) / 10;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className="h-full bg-primary transition-[width] duration-300"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** A labelled figure in the stats grid. */
export function Stat({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  tone?: Tone;
}) {
  const text = tone === "neutral" ? "text-foreground" : TONES[tone].split(" ").slice(1).join(" ");
  return (
    <div className="rounded-md border border-border bg-card px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${text}`}>{value}</div>
    </div>
  );
}

export function Notice({
  tone,
  children,
}: {
  tone: "warning" | "danger" | "info";
  children: ReactNode;
}) {
  return <div className={`rounded-md px-3 py-2 text-sm ${TONES[tone]}`}>{children}</div>;
}

/** A square button that is only an icon; `label` is its accessible name and tooltip. */
export function IconButton({
  label,
  active = false,
  disabled = false,
  large = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  large?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 ${
        large
          ? "h-12 w-12 bg-primary text-primary-foreground hover:bg-primary/90"
          : "h-9 w-9 hover:bg-muted"
      } ${active && !large ? "text-primary" : ""}`}
    >
      {children}
    </button>
  );
}

/** `m:ss`. */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Album art, or a plain tile when the song has none. */
export function Cover({ src, size, alt }: { src: string; size: string; alt: string }) {
  return src ? (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className={`${size} shrink-0 rounded-md object-cover`}
    />
  ) : (
    <div aria-hidden className={`${size} shrink-0 rounded-md bg-muted`} />
  );
}

/**
 * How many list rows of `rowPx` fit in a tile after `reservedPx` for its summary line; `fallback`
 * outside a tile frame. At least one.
 */
export function rowsThatFit(
  tile: { readonly height: number } | undefined,
  rowPx = 22,
  reservedPx = 32,
  fallback = 3,
): number {
  if (!tile) return fallback;
  return Math.max(1, Math.floor((tile.height - reservedPx) / rowPx));
}

/** A thumbnail's compact row: a label that truncates, and a figure or badge at the end. */
export function TileRow({ label, end }: { label: ReactNode; end?: ReactNode }) {
  return (
    <li className="flex min-w-0 items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {end !== undefined && (
        <span className="shrink-0 tabular-nums text-muted-foreground">{end}</span>
      )}
    </li>
  );
}

/**
 * A section's heading: icon, name and (optional) a short note, the same on every section of a
 * page. `end` sits at the right (counts, a switch).
 */
export function SectionTitle({
  icon,
  title,
  note,
  end,
}: {
  icon: ReactNode;
  title: string;
  note?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
        {icon}
        {title}
      </h3>
      {note !== undefined && <span className="text-xs text-muted-foreground">{note}</span>}
      {end !== undefined && <div className="ml-auto flex items-center gap-2">{end}</div>}
    </div>
  );
}
