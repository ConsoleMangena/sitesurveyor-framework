import { ACADEMY_TRACKS } from "./curriculum.ts";

/** Track options for the admin course editor: the curated tracks plus General. */
export const TRACK_OPTIONS = [
  ...ACADEMY_TRACKS.map((track) => ({ value: track.id, label: track.label })),
  { value: "general", label: "General" },
];

/** Known tracks plus the row's own custom track, so it stays selectable when editing. */
export function trackOptionsFor(currentTrack: string) {
  const known = new Set(TRACK_OPTIONS.map((option) => option.value));
  if (currentTrack && !known.has(currentTrack)) {
    const words = currentTrack.replace(/[-_]+/g, " ").trim();
    return [
      ...TRACK_OPTIONS,
      { value: currentTrack, label: words.charAt(0).toUpperCase() + words.slice(1) },
    ];
  }
  return TRACK_OPTIONS;
}
