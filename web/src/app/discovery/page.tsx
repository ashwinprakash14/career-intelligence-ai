import { readDiscoveryDashboardData } from "@/lib/discovery-data";
import { DiscoveryView } from "@/components/discovery-view";

export const dynamic = "force-dynamic";

export default function DiscoveryPage() {
  const data = readDiscoveryDashboardData();
  return <DiscoveryView initial={data} />;
}
