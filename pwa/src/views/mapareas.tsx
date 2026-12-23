import type { MapArea } from "../ext";

/** What an extension draws on a map (`shade`), under the markers. */
export function MapAreas({ areas, width, height }: { areas: MapArea[]; width: number; height: number }) {
  if (!areas.length) return null;
  return (
    <svg class="map-areas" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {areas.map((a, i) =>
        a.line ? (
          <path key={i} class={a.faint ? "line faint" : "line"} d={a.path} stroke={a.color} style={{ "--px": `${a.line}px` }} />
        ) : (
          <path key={i} class={a.faint ? "faint" : undefined} d={a.path} fill={a.color} stroke={a.color} />
        ))}
    </svg>
  );
}
