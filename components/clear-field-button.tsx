// An optional end date: a date Input with a "✕ Clear" under it that empties it
// (native date pickers have no clear of their own) and, given `min` (the start), refuses
// a day before it: the picker greys those days out and the field says why.
import { Input } from "@heroui/input";

function ClearLink({ onClear }: { onClear: () => void }) {
  return (
    <button type="button" className="text-primary hover:underline" onClick={onClear}>
      ✕ Clear
    </button>
  );
}

export function ClearFieldButton({ show, onClear, label = "Clear" }: { show: boolean; onClear: () => void; label?: string }) {
  if (!show) return null;
  return (
    <button type="button" aria-label={label} title={label} className="shrink-0 text-default-500 hover:text-default-800 text-base leading-none px-1" onClick={onClear}>
      ✕
    </button>
  );
}

/** Whether an optional end date is before its start (both "YYYY-MM-DD"; blank never is). */
export function endsBeforeStart(start: string | null | undefined, end: string | null | undefined): boolean {
  return !!start && !!end && end < start;
}

export function EndDateInput({
  label,
  value,
  onChange,
  min,
  description,
  size,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** The start: an end before it is refused. */
  min?: string | null;
  description?: string;
  size?: "sm" | "md" | "lg";
}) {
  const invalid = endsBeforeStart(min, value);
  return (
    <Input
      label={label}
      type="date"
      size={size}
      placeholder=" "
      value={value}
      min={min ?? undefined}
      onValueChange={onChange}
      isInvalid={invalid}
      errorMessage={
        invalid ? (
          <span>
            Must be on or after the start date · <ClearLink onClear={() => onChange("")} />
          </span>
        ) : undefined
      }
      // The clear sits under the field, not inside it: Safari's date input
      // hides anything placed in the box beside it.
      description={
        value || description ? (
          <span>
            {description}
            {value ? (
              <>
                {description ? " · " : ""}
                <ClearLink onClear={() => onChange("")} />
              </>
            ) : null}
          </span>
        ) : undefined
      }
    />
  );
}
