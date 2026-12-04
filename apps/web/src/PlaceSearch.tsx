import { useEffect, useId, useState } from "react";
import { Search } from "lucide-react";
import { GEOGRAPHIES, type Geography } from "@heat/intelligence";
import { loadGeographies } from "./data";

export function PlaceSearch({ mode, onChoose }: { mode: "live" | "demo"; onChoose: (geography: Geography) => void }) {
  const [query, setQuery] = useState(""), [open, setOpen] = useState(false), [active, setActive] = useState(0), [places, setPlaces] = useState<Geography[]>([...GEOGRAPHIES]);
  const [fallback, setFallback] = useState(false), [loading, setLoading] = useState(false);
  const id = useId();
  useEffect(() => {
    const controller = new AbortController();
    if (mode === "demo") { setPlaces(GEOGRAPHIES.filter(place => `${place.label} ${place.id}`.toLowerCase().includes(query.toLowerCase()))); setFallback(false); setLoading(false); return; }
    const timeout = setTimeout(() => {
      setLoading(true); loadGeographies(query, controller.signal).then(data => { if (!controller.signal.aborted) { setPlaces(data); setFallback(false); setLoading(false); } }).catch(() => { if (!controller.signal.aborted) { setPlaces(GEOGRAPHIES.filter(place => `${place.label} ${place.id}`.toLowerCase().includes(query.toLowerCase()))); setFallback(true); setLoading(false); } });
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [query, mode]);
  const visible = places.slice(0, 30);
  function choose(place: Geography) { onChoose(place); setQuery(""); setOpen(false); setActive(0); }
  return <div className="place-search" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <Search size={17} aria-hidden="true" /><input role="combobox" aria-label="Go to a supported city" aria-controls={`${id}-list`} aria-expanded={open} aria-autocomplete="list" aria-activedescendant={open && visible[active] ? `${id}-${active}` : undefined}
      placeholder="Go to a city" value={query} maxLength={80} onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); }}
      onKeyDown={event => { if (event.key === "Escape") setOpen(false); if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setActive(i => Math.min(visible.length - 1, i + 1)); } if (event.key === "ArrowUp") { event.preventDefault(); setActive(i => Math.max(0, i - 1)); } if (event.key === "Enter" && open && visible[active]) { event.preventDefault(); choose(visible[active]!); } }} />
    {open && <div className="place-results"><div className="place-results-heading">{loading ? "Searching supported places…" : fallback ? "Bundled places · live search unavailable" : "Supported city / metro registry"}</div><ul role="listbox" id={`${id}-list`} aria-label="Supported places">{visible.map((place, index) => <li key={place.id} role="option" aria-selected={index === active} id={`${id}-${index}`}><button onMouseDown={event => event.preventDefault()} onClick={() => choose(place)} onMouseEnter={() => setActive(index)} tabIndex={-1}><strong>{place.label}</strong><span>{place.kind} · {place.countryCode}</span></button></li>)}</ul>{!visible.length && <p>No supported place matches. This means coverage is unavailable here, not zero activity.</p>}<small>Choosing a place moves the map and searches that area.</small></div>}
  </div>;
}
