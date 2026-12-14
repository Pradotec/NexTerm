import { useSettings } from "@/stores/settings";
import { Dashboard } from "@/features/dashboard/Dashboard";
import { Launcher } from "./Launcher";
import { Zones } from "./Zones";

/** The empty-workspace home screen chosen in Settings → Appearance → Home screen. */
export function Home() {
  const home = useSettings((s) => s.values["appearance.home"]);
  if (home === "launcher") return <Launcher />;
  if (home === "zones") return <Zones />;
  return <Dashboard />;
}
