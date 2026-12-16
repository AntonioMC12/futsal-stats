import { VideoSettings, youtubeId } from './match-clip';

export interface Broadcast extends VideoSettings {
  sourceType: 'youtube' | 'rfaf';
}
export function parseBroadcast(value: string): Broadcast | null {
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const id = youtubeId(value);
    if (id) return { sourceType: 'youtube', sourceVideoId: id };
    const path = u.pathname.match(/^\/videos\/(?:detail\/)?(\d+-[a-z0-9-]+)\/?$/i);
    if (path && ['www.tv.rfaf.es', 'tv.rfaf.es'].includes(u.hostname))
      return { sourceType: 'rfaf', sourceVideoId: path[1] };
  } catch {}
  return null;
}
export function broadcastLink(source: VideoSettings) {
  const id = source.sourceVideoId;
  if (source.sourceType === 'youtube' && /^[\w-]{11}$/.test(id))
    return 'https://www.youtube.com/watch?v=' + id;
  if (source.sourceType === 'rfaf' && /^\d+-[a-z0-9-]+$/i.test(id))
    return 'https://www.tv.rfaf.es/videos/detail/' + id;
  return '';
}
export function playerUrl(source: Broadcast) {
  const url = broadcastLink(source);
  if (!url) throw Error('Enlace de vídeo no válido');
  return source.sourceType === 'rfaf'
    ? url
    : 'https://www.youtube-nocookie.com/embed/' +
        source.sourceVideoId +
        '?playsinline=1&enablejsapi=1&origin=' +
        encodeURIComponent(location.origin);
}
