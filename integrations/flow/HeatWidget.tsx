"use client";

import { useEffect, useRef } from "react";
import { mountHeatWidget, type HeatEmbedOptions } from "@heat/widget";

/** Optional React adapter. @heat/widget itself has no React dependency. */
export function HeatWidget({ baseURL, options = {} }: { baseURL: string; options?: HeatEmbedOptions }) {
  const container = useRef<HTMLDivElement>(null);
  const optionsKey = JSON.stringify(options);
  useEffect(() => {
    if (!container.current) return;
    const handle = mountHeatWidget(container.current, baseURL, JSON.parse(optionsKey) as HeatEmbedOptions);
    return () => handle.destroy();
  }, [baseURL, optionsKey]);
  return <div ref={container} aria-label="HEAT discovery map" style={{ minWidth: 0, overflow: "hidden", borderRadius: 16 }} />;
}
