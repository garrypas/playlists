/**
 * Loudness normalisation turns every song in a playlist down to the quietest one, but never below this level (LUFS):
 * songs quieter than it play as they are.
 */
export const MIN_PLAYLIST_LOUDNESS = -18

/**
 * The level (LUFS) a playlist's songs are brought down to: its quietest measured song (`loudness` null: not measured
 * yet, or silent), but no quieter than `MIN_PLAYLIST_LOUDNESS`. Null when none has been measured.
 */
export function playlistLoudness(tracks: { loudness: number | null }[]): number | null {
  const measured = tracks.flatMap((track) => (track.loudness === null ? [] : [track.loudness]))
  return measured.length === 0 ? null : Math.max(MIN_PLAYLIST_LOUDNESS, Math.min(...measured))
}

/**
 * The level (0–1, to 0.001) that turns a song of `loudness` down to the playlist's `target`. Songs are never turned
 * up, so it's 1 when the song is already at or below the target, or either isn't known.
 */
export function normalisationGain(loudness: number | null, target: number | null): number {
  if (loudness === null || target === null || loudness <= target) return 1
  return Math.round(10 ** ((target - loudness) / 20) * 1000) / 1000
}
