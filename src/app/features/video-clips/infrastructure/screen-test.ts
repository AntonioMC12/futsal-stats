import { youtubeId } from '../domain/match-clip';

export function embedUrl(value: string) {
  const id = youtubeId(value);
  if (id) return 'https://www.youtube-nocookie.com/embed/' + id + '?playsinline=1';
  try {
    const u = new URL(value);
    if (
      u.origin === 'https://www.tv.rfaf.es' &&
      /^\/videos\/(detail\/)?\d+-[a-z0-9-]+\/?$/i.test(u.pathname)
    )
      return u.origin + u.pathname;
  } catch {}
  return '';
}

// Locate the test card from two coloured strips, even with browser chrome or letterboxing.
export function locateCard({ data, width, height }: ImageData) {
  function strip(bottom: boolean) {
    for (let y = bottom ? height - 1 : 0; y >= 0 && y < height; y += bottom ? -1 : 1) {
      let start = -1;
      for (let x = 0; x <= width; x++) {
        const i = (y * width + x) * 4;
        const match =
          x < width &&
          data[i + 2] > 170 &&
          (bottom ? data[i] < 95 && data[i + 1] > 175 : data[i] > 175 && data[i + 1] < 95);
        if (match && start < 0) start = x;
        if (!match && start >= 0) {
          if (x - start >= 64) return { x: start, y, w: x - start };
          start = -1;
        }
      }
    }
    return null;
  }
  const a = strip(false),
    b = strip(true);
  if (!a || !b || Math.abs(a.x - b.x) > 3 || Math.abs(a.w - b.w) > 4) return null;
  const h = b.y - a.y + 1;
  if (Math.abs(h / a.w - 9 / 16) > 0.025) return null;
  return { x: a.x + 2, y: a.y + 2, w: a.w - 4, h: h - 4 };
}

export function paintCard(ctx: CanvasRenderingContext2D, t: number) {
  const { width: w, height: h } = ctx.canvas;
  ctx.fillStyle = '#073b42';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#89bcb7';
  ctx.lineWidth = 3;
  ctx.strokeRect(w * 0.05, h * 0.09, w * 0.9, h * 0.82);
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, h * 0.2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ff00ff';
  ctx.fillRect(0, 0, w, h * 0.035);
  ctx.fillStyle = '#00ffff';
  ctx.fillRect(0, h * 0.965, w, h * 0.035);
  ctx.fillStyle = 'white';
  ctx.font = 'bold ' + Math.round(w * 0.045) + 'px sans-serif';
  ctx.fillText('FUTSAL  /  ' + t.toFixed(1) + ' s', w * 0.09, h * 0.22);
  ctx.beginPath();
  ctx.arc(
    w * (0.5 + 0.37 * Math.sin(t * 1.6)),
    h * (0.5 + 0.21 * Math.sin(t * 3)),
    h * 0.042,
    0,
    Math.PI * 2,
  );
  ctx.fill();
}

export function cropCard(video: HTMLVideoElement, output: HTMLCanvasElement) {
  const scan = document.createElement('canvas');
  scan.width = Math.min(640, video.videoWidth);
  scan.height = Math.round((scan.width * video.videoHeight) / video.videoWidth);
  const probe = scan.getContext('2d', { willReadFrequently: true })!;
  const ctx = output.getContext('2d')!;
  return () => {
    probe.drawImage(video, 0, 0, scan.width, scan.height);
    const card = locateCard(probe.getImageData(0, 0, scan.width, scan.height));
    if (!card) return false;
    const sx = video.videoWidth / scan.width,
      sy = video.videoHeight / scan.height;
    ctx.drawImage(
      video,
      card.x * sx,
      card.y * sy,
      card.w * sx,
      card.h * sy,
      0,
      0,
      output.width,
      output.height,
    );
    return true;
  };
}
