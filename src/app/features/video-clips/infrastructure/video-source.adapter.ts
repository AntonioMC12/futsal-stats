import type { SourceType } from '../domain/match-clip';

import type { CameraBuffer } from './mp4';

export interface VideoSourceAdapter {
  start?: () => Promise<CameraBuffer>;
  trim?: (file: Blob, end: number) => Promise<Blob>;
  markerUrl?: (id: string, startMs: number) => string;
  playback: boolean;
  seek: boolean;
  capture: boolean;
  exportFile: boolean;
  audio: boolean;
}
export function capabilities(type: SourceType): VideoSourceAdapter {
  const encode = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
  const camera = encode && !!navigator.mediaDevices?.getUserMedia;
  return {
    start:
      type === 'camera' && camera
        ? async () => new (await import('./mp4')).CameraBuffer()
        : undefined,
    trim:
      type === 'file' && encode
        ? async (file, end) => (await import('./mp4')).trimVideo(file, end)
        : undefined,
    markerUrl:
      type === 'youtube'
        ? (id, startMs) =>
            'https://www.youtube.com/watch?v=' +
            encodeURIComponent(id) +
            '&t=' +
            Math.max(0, Math.floor(startMs / 1000)) +
            's'
        : undefined,
    playback: type === 'file' || (type === 'camera' && camera),
    seek: type === 'file',
    capture: type === 'camera' && camera,
    exportFile: type === 'camera' ? camera : type === 'file' && encode,
    audio: type !== 'youtube' && typeof AudioEncoder !== 'undefined',
  };
}

export async function inspectVideo(blob: Blob, duration: 10 | 30 = 30) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(blob);
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('El dispositivo no pudo reproducir el MP4.'));
      const timeout = setTimeout(fail, 15000);
      video.onloadeddata = () => {
        clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timeout);
        fail();
      };
      video.src = url;
      video.load();
    });
    if (
      !video.videoWidth ||
      !Number.isFinite(video.duration) ||
      Math.abs(video.duration - duration) > 0.15
    )
      throw new Error('El vídeo no contiene ' + duration + ' s reproducibles.');
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = Math.round((160 * video.videoHeight) / video.videoWidth);
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | undefined>((resolve) =>
      canvas.toBlob((b) => resolve(b ?? undefined), 'image/jpeg', 0.75),
    );
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
