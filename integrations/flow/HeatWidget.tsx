"use client";

import { useEffect, useRef, useState } from "react";
import { mountHeatWidget, type HeatEmbedOptions, type HeatWidgetHandle } from "@heat/widget";

/** Optional React adapter. @heat/widget itself has no React dependency. */
export function HeatWidget({ baseURL, options = {} }: { baseURL: string; options?: HeatEmbedOptions }) {
  const container = useRef<HTMLDivElement>(null);
  const handle = useRef<HeatWidgetHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const optionsKey = JSON.stringify(options);
  useEffect(() => {
    if (!container.current) return;
    try {
      handle.current = mountHeatWidget(container.current, baseURL, JSON.parse(optionsKey) as HeatEmbedOptions);
      setError(null);
    } catch { setError("This HEAT widget needs a valid, authorized host configuration."); }
    return () => { handle.current?.destroy(); handle.current = null; };
  }, [baseURL]);
  useEffect(() => {
    if (!container.current) return;
    try {
      if (handle.current) handle.current.update(JSON.parse(optionsKey) as HeatEmbedOptions);
      else handle.current = mountHeatWidget(container.current, baseURL, JSON.parse(optionsKey) as HeatEmbedOptions);
      setError(null);
    } catch {
      handle.current?.destroy(); handle.current = null;
      setError("This HEAT view is unavailable in the current host configuration.");
    }
  }, [optionsKey]);
  return <div style={{ minWidth: 0, borderRadius: 16 }}>
    {error && <p role="alert">{error}</p>}
    <div ref={container} aria-label="HEAT discovery map" style={{ minWidth: 0, overflow: "hidden", borderRadius: 16 }} />
  </div>;
}
