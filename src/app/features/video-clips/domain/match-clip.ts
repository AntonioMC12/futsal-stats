import { createId } from '../../../core/utils/id';
import { Match } from '../../../shared/models/match';
import { formatGameClock, projectRemaining } from '../../../core/clock/match-clock';

export const states = {
  pending: 'Pendiente',
  waiting: 'Esperando señal',
  processing: 'Procesando',
  available: 'Disponible',
  marker: 'Solo marcador',
  error: 'Error',
};
export type ClipStatus = keyof typeof states;
export type SourceType = 'camera' | 'youtube' | 'file';
export interface VideoSettings {
  sourceType: SourceType;
  sourceVideoId: string;
  originMs: number;
  videoOffsetMs: number;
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
  status: ClipStatus;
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

export function mark(
  match: Match,
  settings: VideoSettings,
  now: number,
  number: number,
): MatchClip {
  const { originMs, videoOffsetMs, sourceType, sourceVideoId } = settings;
  const end = now - originMs - videoOffsetMs;
  return {
    kind: 'clip',
    id: createId(),
    matchId: match.id,
    number,
    period: match.currentPeriod,
    matchClockMs: match.status === 'ready' ? 0 : projectRemaining(match.clock, now),
    capturedAt: now,
    durationSeconds: 30,
    sourceType,
    sourceVideoId,
    originMs,
    videoOffsetMs,
    sourceStartMs: end - 30000,
    sourceEndMs: end,
    updatedAt: now,
    dirty: 1,
    favorite: false,
    deleted: false,
    status: sourceType === 'camera' ? 'pending' : 'marker',
    errorMessage: '',
  };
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
