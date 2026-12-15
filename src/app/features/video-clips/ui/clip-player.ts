import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { VideoClipsStore } from '../application/video-clips.store';
import { MatchClip, clipName } from '../domain/match-clip';
import { Match } from '../../../shared/models/match';

@Component({
  selector: 'app-clip-player',
  template: `
    @if (url()) {
      @if (open()) {
        <video
          #player
          controls
          playsinline
          preload="metadata"
          [src]="url()"
          (error)="missing.emit()"
        ></video>
        <div>
          <button (click)="player.currentTime = 0; player.play()">Repetir</button>
          <button (click)="player.playbackRate = player.playbackRate === 1 ? 0.5 : 1">
            0,5× / 1×
          </button>
          @if (shareable()) {
            <button (click)="share()">Compartir</button>
          }
          <a [href]="url()" [download]="file!.name">Descargar MP4</a>
          <button (click)="open.set(false)">Cerrar vídeo</button>
        </div>
        <small>En Compartir elige Guardar vídeo o Guardar en Archivos cuando aparezcan.</small>
      } @else {
        <button (click)="open.set(true)">
          @if (thumb()) {
            <img [src]="thumb()" alt="" />
          }
          ▶ Ver clip
        </button>
      }
    }
  `,
  styleUrl: './clips.scss',
  styles:
    'video{width:100%;max-height:40dvh;background:black}img{width:5rem;vertical-align:middle;border-radius:.35rem}',
})
export class ClipPlayer {
  readonly clip = input.required<MatchClip>();
  readonly match = input.required<Match>();
  readonly missing = output<void>();
  readonly failed = output<void>();
  private store = inject(VideoClipsStore);
  private id = computed(() => this.clip().id);
  readonly open = signal(false);
  readonly url = signal('');
  readonly thumb = signal('');
  readonly shareable = signal(false);
  file?: File;
  constructor() {
    effect((onCleanup) => {
      const id = this.id();
      let alive = true;
      let url = '',
        thumb = '';
      onCleanup(() => {
        alive = false;
        URL.revokeObjectURL(url);
        URL.revokeObjectURL(thumb);
      });
      void this.store.db.clipFiles
        .get(id)
        .then((record) => {
          if (!alive) return;
          if (!record?.blob.size) {
            this.missing.emit();
            return;
          }
          this.file = new File([record.blob], clipName(this.match(), this.clip()), {
            type: 'video/mp4',
          });
          this.url.set((url = URL.createObjectURL(this.file)));
          if (record.thumbnail) this.thumb.set((thumb = URL.createObjectURL(record.thumbnail)));
          this.shareable.set(
            typeof navigator.share === 'function' && !!navigator.canShare?.({ files: [this.file] }),
          );
        })
        .catch(() => this.failed.emit());
    });
  }
  async share() {
    if (!this.file) return;
    try {
      await navigator.share({ files: [this.file] });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) this.failed.emit();
    }
  }
}
