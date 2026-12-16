export interface YoutubePlayer {
  getCurrentTime(): number;
  getDuration(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  destroy(): void;
}
interface YoutubeApi {
  Player: new (
    frame: HTMLIFrameElement,
    options: { events: { onReady: () => void; onError: () => void } },
  ) => YoutubePlayer;
}
let pending: Promise<YoutubeApi> | undefined;
export function youtubeApi() {
  const host = window as Window & { YT?: YoutubeApi; onYouTubeIframeAPIReady?: () => void };
  if (host.YT?.Player) return Promise.resolve(host.YT);
  if (pending) return pending;
  pending = new Promise<YoutubeApi>((resolve, reject) => {
    const script = document.createElement('script');
    const previous = host.onYouTubeIframeAPIReady;
    function finish() {
      clearTimeout(timeout);
      host.onYouTubeIframeAPIReady = previous;
      if (host.YT?.Player) resolve(host.YT);
      else {
        script.remove();
        pending = undefined;
        reject(Error('Controles de YouTube no disponibles.'));
      }
    }
    const timeout = setTimeout(finish, 12000);
    host.onYouTubeIframeAPIReady = () => {
      finish();
      previous?.();
    };
    script.onerror = finish;
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(script);
  });
  return pending;
}
