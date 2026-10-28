/**
 * The loading overlay: the current page stays where it is, dimmed under a
 * see-through layer, with a spinner and a line of text in the middle of the
 * screen. The layer also takes the clicks, so a second click cannot start
 * another navigation while one is loading.
 */
export function PageLoader({ text = 'Loading…' }: { text?: string }) {
  return (
    <div className="page-loading-backdrop">
      <div className="page-loading" role="status" aria-live="polite">
        <span className="page-loading-spinner" aria-hidden />
        <span>{text}</span>
      </div>
    </div>
  );
}
