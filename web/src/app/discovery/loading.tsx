import { PageFrame } from "@/components/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

export default function DiscoveryLoading() {
  return (
    <PageFrame width="wide">
      <div aria-label="Loading discovery">
        <Skeleton className="h-9 w-72" />
        <Skeleton className="mt-3 h-4 w-full max-w-lg" />
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
        <Skeleton className="mt-6 h-40 w-full" />
      </div>
    </PageFrame>
  );
}
