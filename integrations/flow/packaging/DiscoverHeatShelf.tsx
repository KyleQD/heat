"use client";

import { useEffect, useState } from "react";
import { HeatWidget } from "@/integrations/flow/HeatWidget";

/** Add this shelf to the current Discover component after reviewing that source. */
export function DiscoverHeatShelf() {
  const [baseURL, setBaseURL] = useState<string | null>(null);
  useEffect(() => { setBaseURL(new URL("/heat/", window.location.origin).href); }, []);
  return <section aria-labelledby="discover-heat-heading" style={{ minWidth: 0 }}>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
      <h2 id="discover-heat-heading">Explore the HEAT map</h2>
      <a href="/heat/">Open full map</a>
    </div>
    <p>Browse the public events available in HEAT. Choose an area to explore.</p>
    {baseURL
      ? <HeatWidget baseURL={baseURL} options={{ task: "discover", layer: "events", period: "7d", mode: "live", theme: "flow", size: "compact", capabilities: { location: false, expand: true } }} />
      : <p role="status">Loading the map…</p>}
  </section>;
}
