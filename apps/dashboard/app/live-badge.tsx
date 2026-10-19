function FlashlightIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M18 6c0 2.2-1.8 4-4 4H9.5L8 18H6l1.5-8H4l1-2h3.5L9 4h5c2.2 0 4 1.8 4 4Z"
        fill="currentColor"
        opacity="0.9"
      />
      <path
        d="M10 10h4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.5"
      />
    </svg>
  );
}

export function LiveBadge() {
  return (
    <span className="pill live">
      <FlashlightIcon />
      live
    </span>
  );
}

export function ModeBadge({ paper }: { paper: boolean }) {
  if (paper) return <span className="pill paper" title="paper">P</span>;
  return <LiveBadge />;
}

/** Bot process health from last snapshot age (online / stale / offline). */
export function FeedBadge({
  state,
  label,
  detail,
}: {
  state: 'online' | 'stale' | 'offline';
  label: string;
  detail?: string;
}) {
  return (
    <span
      className={`pill feed-${state}`}
      title={detail ?? 'Inferred from the last dashboard snapshot the bot pushed'}
    >
      <span className="feed-dot" aria-hidden="true" />
      {label}
      {detail ? <span className="feed-detail">{detail}</span> : null}
    </span>
  );
}
