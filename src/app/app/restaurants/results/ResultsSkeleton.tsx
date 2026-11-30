/**
 * Placeholder grid shown the instant the results route opens (and as the
 * route's loading boundary), so "Find tables" never looks like it did nothing
 * while the directory search is in flight.
 */
export function ResultsSkeleton({ withBar = false }: { withBar?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Finding tables">
      {withBar && (
        <div className="mb-5 h-[92px] animate-pulse rounded-2xl border border-slate-200 bg-white dark:border-white/10 dark:bg-white/5" />
      )}
      <div className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-400">
        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-brand" />
        Finding tables…
      </div>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div
            key={i}
            className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/5"
          >
            <div className="h-44 w-full animate-pulse bg-slate-100 dark:bg-white/10" />
            <div className="space-y-2 p-4">
              <div className="h-4 w-2/3 animate-pulse rounded bg-slate-100 dark:bg-white/10" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-slate-100 dark:bg-white/10" />
              <div className="h-3 w-1/3 animate-pulse rounded bg-slate-100 dark:bg-white/10" />
              <div className="flex gap-1.5 pt-2">
                {[0, 1, 2, 3].map((j) => (
                  <span key={j} className="h-6 w-16 animate-pulse rounded-lg bg-slate-100 dark:bg-white/10" />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
