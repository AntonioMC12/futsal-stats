import {
  Component,
  ElementRef,
  inject,
  input,
  computed,
  signal,
  DestroyRef,
  viewChild,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Broadcast, playerUrl } from '../domain/broadcast';
import { youtubeApi, YoutubePlayer } from '../infrastructure/youtube';

@Component({
  selector: 'app-broadcast-frame',
  template: `
    <iframe
      #frame
      [src]="url()"
      [title]="source().sourceType === 'youtube' ? 'YouTube' : 'RFAF TV'"
      allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
      allowfullscreen
      referrerpolicy="strict-origin-when-cross-origin"
    ></iframe>
  `,
  styles:
    ':host{display:block;min-height:0;background:#000}iframe{display:block;width:100%;height:100%;border:0}',
})
export class BroadcastFrame {
  readonly source = input.required<Broadcast>();
  private sanitizer = inject(DomSanitizer);
  readonly url = computed(() =>
    this.sanitizer.bypassSecurityTrustResourceUrl(playerUrl(this.source())),
  );
  private frame = viewChild.required<ElementRef<HTMLIFrameElement>>('frame');
  private destroy = inject(DestroyRef);
  private player?: YoutubePlayer;
  readonly ready = signal(false);
  readonly warning = signal('');
  async ngAfterViewInit() {
    if (this.source().sourceType !== 'youtube') return;
    try {
      const api = await youtubeApi();
      if (this.destroy.destroyed) return;
      this.player = new api.Player(this.frame().nativeElement, {
        events: {
          onReady: () => this.ready.set(true),
          onError: () => {
            this.ready.set(false);
            this.warning.set('YouTube no permite reproducir este vídeo aquí.');
          },
        },
      });
      this.destroy.onDestroy(() => this.player?.destroy());
    } catch {
      this.warning.set('Usa los controles del reproductor.');
    }
  }
  seek(delta: number | 'end') {
    const p = this.player;
    if (!p || !this.ready()) return;
    const duration = p.getDuration();
    if (!duration) {
      this.warning.set('Inicia la reproducción para navegar.');
      return;
    }
    this.warning.set('');
    const target = delta === 'end' ? duration - 1 : p.getCurrentTime() + delta;
    p.seekTo(Math.max(0, Math.min(duration - 1, target)), true);
    p.playVideo();
  }
}
