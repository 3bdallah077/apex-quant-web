import { snapshot } from "@/engine/providers";
import Dashboard from "./dashboard";
export const dynamic = "force-dynamic";
export default async function Page() {
  const { initial, clock } = await snapshot();
  return <Dashboard initial={initial} clock={clock} />;
}
