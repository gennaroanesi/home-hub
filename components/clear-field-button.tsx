// A small ✕ inside an optional field (an end date) that empties it, for
// HeroUI Inputs' endContent. Native date pickers have no clear of their own.
export function ClearFieldButton({ show, onClear, label = "Clear" }: { show: boolean; onClear: () => void; label?: string }) {
  if (!show) return null;
  return (
    <button type="button" aria-label={label} className="text-default-400 hover:text-default-600 text-sm px-1" onClick={onClear}>
      ✕
    </button>
  );
}
