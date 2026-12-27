export function OverviewSkeleton() {
  return (
    <div className="data-placeholder space-y-6" aria-hidden>
      <div className="bento-card grid grid-cols-2 divide-y divide-border/60 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="px-6 py-5">
            <div className="flex items-center gap-2">
              <div className="size-6 shrink-0 animate-pulse rounded-[7px] bg-muted" />
              <div className="h-3 w-16 animate-pulse rounded-full bg-muted" />
            </div>
            <div className="mt-3 h-[29px] w-20 animate-pulse rounded-md bg-muted" />
          </div>
        ))}
      </div>

      <section className="overview-card overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-5 py-3">
          <div className="flex items-center gap-2">
            <div className="h-4 w-14 animate-pulse rounded bg-muted" />
            <div className="h-7 w-24 animate-pulse rounded-md bg-muted" />
          </div>
          <div className="h-7 w-48 animate-pulse rounded-md bg-muted" />
        </div>
        <div className="h-8 border-b border-border/60 bg-muted/20" />
        <div className="divide-y divide-border/50">
          {Array.from({ length: 3 }, (_, row) => (
            <div key={row} className="flex items-center justify-between px-5 py-3">
              <div className="h-4 w-36 animate-pulse rounded bg-muted" />
              <div className="flex items-center gap-8">
                <div className="h-3.5 w-10 animate-pulse rounded bg-muted" />
                <div className="h-3.5 w-14 animate-pulse rounded bg-muted" />
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="overview-card p-6">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1.5">
            <div className="h-4 w-20 animate-pulse rounded bg-muted" />
            <div className="h-3 w-10 animate-pulse rounded bg-muted" />
          </div>
          <div className="h-6 w-24 animate-pulse rounded-full bg-muted" />
        </div>
        <div className="mt-4 flex h-40 items-end gap-[3px] rounded-xl bg-muted/20 px-2 pt-3 pb-1">
          {Array.from({ length: 30 }, (_, cell) => (
            <div
              key={cell}
              className="flex-1 animate-pulse rounded-[2px] bg-muted"
              style={{ height: `${18 + ((cell * 29) % 72)}%` }}
            />
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <div className="h-3 w-32 animate-pulse rounded-full bg-muted" />
          <div className="h-3 w-20 animate-pulse rounded-full bg-muted" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {[0, 1].map((idx) => (
          <div key={idx} className="overview-card p-6">
            <div className="flex items-start justify-between">
              <div className="space-y-1.5">
                <div className="h-4 w-24 animate-pulse rounded bg-muted" />
                <div className="h-3 w-10 animate-pulse rounded bg-muted" />
              </div>
              <div className="h-6 w-16 animate-pulse rounded-full bg-muted" />
            </div>
            <div className="mt-4 h-28 animate-pulse rounded-xl bg-muted/60" />
            <div className="mt-2.5 flex justify-between">
              <div className="h-3 w-14 animate-pulse rounded bg-muted" />
              <div className="h-3 w-12 animate-pulse rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="overview-card p-6">
          <div className="h-4 w-24 animate-pulse rounded bg-muted" />
          <div className="mt-4 h-6 w-24 animate-pulse rounded-md bg-muted" />
          <div className="mt-5 space-y-4">
            {Array.from({ length: 5 }, (_, row) => (
              <div key={row} className="space-y-1.5">
                <div className="h-2.5 w-full animate-pulse rounded-full bg-muted" />
                <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
        </div>
        <div className="overview-card p-6">
          <div className="h-4 w-28 animate-pulse rounded bg-muted" />
          <div className="mt-5 divide-y divide-border/50 border-t border-border/60">
            {Array.from({ length: 7 }, (_, row) => (
              <div key={row} className="grid h-11 grid-cols-[76px_minmax(0,1fr)_auto] items-center gap-3">
                <div className="h-5 w-14 animate-pulse rounded-md bg-muted" />
                <div className="h-3.5 w-3/4 animate-pulse rounded bg-muted" />
                <div className="h-3 w-11 animate-pulse rounded bg-muted" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
