import { ResultsSkeleton } from './ResultsSkeleton';

/** Shown immediately on navigation to the results route. */
export default function Loading() {
  return (
    <div>
      <div className="mb-4">
        <span className="text-sm font-semibold text-slate-500">← Dining</span>
        <div className="mt-2 h-8 w-64 max-w-full animate-pulse rounded-lg bg-slate-100 dark:bg-white/10" />
      </div>
      <ResultsSkeleton withBar />
    </div>
  );
}
