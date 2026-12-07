import type { Episode } from "../shared/media";

export const DEFAULT_EPISODE_LINE_NAME = "默认线路";

export interface EpisodeLineEntry {
  episode: Episode;
  episodeIndex: number;
}

export interface EpisodeLine {
  entries: EpisodeLineEntry[];
  id: string;
  name: string;
}

function lineNameOf(episode: Episode): string {
  return episode.playFrom?.trim() || DEFAULT_EPISODE_LINE_NAME;
}

function normalizedEpisodeTitle(title: string): string {
  return title.trim().replace(/\s+/g, "").toLowerCase();
}

function episodeNumberOf(episode: Episode): number | undefined {
  if (typeof episode.episode === "number" && Number.isFinite(episode.episode)) {
    return episode.episode;
  }

  const title = normalizedEpisodeTitle(episode.title);
  const match = title.match(/(?:第)?0*(\d+)(?:集|期|话)?/);
  if (!match) {
    return undefined;
  }

  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

export function groupEpisodesByLine(episodes: Episode[]): EpisodeLine[] {
  const lines = new Map<string, EpisodeLine>();

  episodes.forEach((episode, episodeIndex) => {
    const name = lineNameOf(episode);
    const line = lines.get(name) ?? { entries: [], id: name, name };
    line.entries.push({ episode, episodeIndex });
    lines.set(name, line);
  });

  return [...lines.values()];
}

export function findLineForEpisode(lines: EpisodeLine[], episode: Episode | null | undefined): EpisodeLine | undefined {
  if (!episode) {
    return lines[0];
  }

  return (
    lines.find((line) => line.entries.some((entry) => entry.episode.id === episode.id)) ?? lines.find((line) => line.name === lineNameOf(episode)) ?? lines[0]
  );
}

export function findEpisodeInLine(line: EpisodeLine, currentEpisode: Episode | null | undefined, currentLinePosition = 0): EpisodeLineEntry | undefined {
  if (!currentEpisode) {
    return line.entries[0];
  }

  const normalizedTitle = normalizedEpisodeTitle(currentEpisode.title);
  const titleMatch = line.entries.find((entry) => normalizedEpisodeTitle(entry.episode.title) === normalizedTitle);
  if (titleMatch) {
    return titleMatch;
  }

  const episodeNumber = episodeNumberOf(currentEpisode);
  if (episodeNumber !== undefined) {
    const numberMatch = line.entries.find((entry) => episodeNumberOf(entry.episode) === episodeNumber);
    if (numberMatch) {
      return numberMatch;
    }
  }

  return line.entries[currentLinePosition] ?? line.entries[0];
}
