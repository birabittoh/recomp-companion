const P: Record<string, string> = {
  back: "M15 5l-7 7 7 7",
  check: "M5 12.5l4.5 4.5L19 7.5",
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  stats: "M5 20V10m7 10V4m7 16v-7",
  trophy: "M8 4h8v5a4 4 0 01-8 0zM8 6H4v1a4 4 0 004 4m8-5h4v1a4 4 0 01-4 4M12 13v4m-4 3h8",
  map: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14m6-12v14",
  globe: "M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9s1.3-6.3 3.8-9z",
  album: "M5 3h14v18H5zM8 6h8v9H8zM8 18h5",
  photo: "M4 7h3l2-2h6l2 2h3v12H4zM12 16a3.5 3.5 0 100-7 3.5 3.5 0 000 7z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  locate: "M12 3v4m0 10v4M3 12h4m10 0h4M12 15a3 3 0 100-6 3 3 0 000 6z",
  close: "M6 6l12 12M18 6L6 18",
  trash: "M5 7h14M10 7V4h4v3m-7 0l1 13h8l1-13",
  settings: "M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 00-2-1.2L14 3h-4l-.5 2.6a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 000 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 002 1.2L10 21h4l.5-2.6a7 7 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  community: "M9 11a3 3 0 100-6 3 3 0 000 6zM3 20a6 6 0 0112 0M17 11a2.5 2.5 0 100-5M17 14a5 5 0 014 5",
  party: "M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4-3.9-3.8 5.4-.8z",
  download: "M12 4v11m0 0l-4-4m4 4l4-4M5 19h14",
  refresh: "M20 11a8 8 0 10-2.3 5.7M20 4v7h-7",
  timeline: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3.5 2",
  chev_left: "M15 5l-7 7 7 7",
  chev_right: "M9 5l7 7-7 7",
  gem: "M6 4h12l3 5-9 11L3 9z",
  chest: "M4 11V8a3 3 0 013-3h10a3 3 0 013 3v3M4 11h16v8H4zM12 11v3",
  npc: "M12 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM5 20a7 7 0 0114 0",
  save: "M12 3l5 9-5 9-5-9z",
  shop: "M9 4h6l-1.5 3h-3zM8.5 7C6 9.5 4 12 4 15.5A4.5 4.5 0 008.5 20h7a4.5 4.5 0 004.5-4.5C20 12 18 9.5 15.5 7",
  interact: "M12 5v9m0 4h.01",
  passage: "M6 21V4h9v17M4 21h13M12 12h.01M19 9l3 3-3 3",
  enemy: "M12 4a7 7 0 00-4 12.7V19h8v-2.3A7 7 0 0012 4zM9.5 11h.01M14.5 11h.01M10 19v-2m4 2v-2",
  sun: "M12 16a4 4 0 100-8 4 4 0 000 8zM12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6L7 7m10 10l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4",
  moon: "M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z",
  sunset: "M7 17a5 5 0 0110 0M12 6v4M5.6 10.6L7 12m11-1.4L17 12M3 17h18M7 21h10",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z",
  eyeOff: "M3 3l18 18M10.6 5.1A9.6 9.6 0 0112 5c6 0 10 7 10 7a17 17 0 01-3.2 3.9M6.6 6.6A17 17 0 002 12s4 7 10 7a9.6 9.6 0 004.4-1M9.9 9.9a3 3 0 004.2 4.2",
  marker: "M12 20s6-5 6-9.5a6 6 0 10-12 0C6 15 12 20 12 20zM12 12.5a2 2 0 100-4 2 2 0 000 4z",
};

export function Icon({ name, style }: { name: keyof typeof P; style?: Record<string, string> }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style={style}>
      <path d={P[name]} />
    </svg>
  );
}
