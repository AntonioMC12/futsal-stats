import { Match } from '../../../shared/models/match';
import { formatGameClock } from '../../../core/clock/match-clock';

// Existing captures remain readable in match history.
export type SourceType = 'camera' | 'youtube' | 'file' | 'rfaf';
export interface VideoSettings {
  sourceType: SourceType;
  sourceVideoId: string;
}
interface VideoRecord extends VideoSettings {
  id: string;
  matchId: string;
  updatedAt: number;
  dirty: 0 | 1;
}
export interface VideoSetup extends VideoRecord {
  kind: 'setup';
}
export interface MatchClip extends VideoRecord {
  kind: 'clip';
  number: number;
  period: number;
  matchClockMs: number;
  capturedAt: number;
  durationSeconds: 30;
  sourceStartMs: number;
  sourceEndMs: number;
  favorite: boolean;
  deleted: boolean;
  status: string;
  errorMessage: string;
}
export type VideoMetadata = MatchClip | VideoSetup;
export interface ClipFile {
  id: string;
  matchId: string;
  blob: Blob;
  thumbnail?: Blob;
}

export function youtubeId(value: string) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split('/');
    const host = url.hostname.replace(/^(www|m)\./, '');
    const id =
      host === 'youtu.be'
        ? parts[1]
        : host === 'youtube.com'
          ? parts[1] === 'watch'
            ? url.searchParams.get('v')
            : ['live', 'embed', 'shorts'].includes(parts[1])
              ? parts[2]
              : null
          : null;
    return id && /^[\w-]{11}$/.test(id) ? id : '';
  } catch {
    return '';
  }
}

export function clipName(match: Match, c: MatchClip) {
  const safe = (s: string) =>
    s
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .slice(0, 55) || 'Equipo';
  return (
    safe(match.homeTeam.name) +
    '-' +
    safe(match.awayTeam.name) +
    '_' +
    c.period +
    'P_' +
    formatGameClock(c.matchClockMs).replace(':', 'm') +
    's_Clip' +
    String(c.number).padStart(2, '0') +
    '.mp4'
  );
}
