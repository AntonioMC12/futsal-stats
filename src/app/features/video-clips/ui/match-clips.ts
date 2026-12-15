import { Component, computed, effect, inject, Injector, input, signal } from '@angular/core';
import { liveQuery } from 'dexie';
import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { formatGameClock } from '../../../core/clock/match-clock';
import { Match } from '../../../shared/models/match';
import { VideoClipsStore } from '../application/video-clips.store';
import { CaptureClipService } from '../application/capture-clip.service';
import { MatchClip, VideoSetup, states, youtubeId } from '../domain/match-clip';
import { capabilities } from '../infrastructure/video-source.adapter';
import type { CameraBuffer } from '../infrastructure/mp4';
import { ClipPlayer } from './clip-player';

@Component({
  selector: 'app-match-clips',
  imports: [ClipPlayer],
  templateUrl: './match-clips.html',
  styleUrl: './clips.scss',
  host: {
    '[class.active]': '!!settings() || clips().length>0',
    '(document:visibilitychange)': 'visibility()',
    '(window:online)': 'refresh()',
    '(document:keydown.escape)': 'open.set(false)',
  },
})
export class MatchClips {
  readonly match = input.required<Match>();
  readonly live = input(false);
  private db = inject(FutsalStatsDb, { optional: true });
  private injector = inject(Injector);
  get store() {
    return this.injector.get(VideoClipsStore);
  }
  readonly id = computed(() => this.match().id);
  readonly settings = signal<VideoSetup | undefined>(undefined);
  readonly clips = signal<MatchClip[]>([]);
  readonly open = signal(false);
  readonly message = signal('');
  readonly cameraState = signal('');
  readonly cameraAdapter = capabilities('camera');
  readonly youtube = capabilities('youtube');
  readonly buffered = signal(0);
  private progress?: ReturnType<typeof setInterval>;
  readonly fileAdapter = capabilities('file');
  readonly states = states;
  readonly clock = formatGameClock;
  readonly seconds = (ms: number) => Math.max(0, ms / 1000);
  protected camera?: CameraBuffer;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  recording?: File;
  constructor() {
    effect((onCleanup) => {
      const id = this.id();
      const db = this.db;
      if (!db?.video) return;
      this.settings.set(undefined);
      this.clips.set([]);
      this.open.set(false);
      const sub = liveQuery(() => db.video.where('matchId').equals(id).toArray()).subscribe({
        next: (rows) => {
          this.settings.set(rows.find((r): r is VideoSetup => r.kind === 'setup'));
          this.clips.set(
            rows
              .filter((r): r is MatchClip => r.kind === 'clip' && !r.deleted)
              .sort((a, b) => b.capturedAt - a.capturedAt),
          );
        },
        error: () => this.notify('No se pudieron leer los clips.'),
      });
      void this.store.recover(id).catch(() => this.notify('No se pudo recuperar el vídeo.'));
      void this.store.sync.sync(id);
      onCleanup(() => {
        sub.unsubscribe();
        this.stop();
        this.recording = undefined;
        clearTimeout(this.timer);
      });
    });
    effect(() => {
      if (this.settings()?.sourceType !== 'camera' || this.match().status === 'finished')
        this.stop();
    });
  }
  refresh() {
    if (this.db?.video) void this.store.sync.sync(this.id());
  }
  visibility() {
    if (document.hidden) {
      if (this.cameraState()) this.stop('Cámara interrumpida. Vuelve a activarla.');
    } else this.refresh();
  }
  notify(message: string) {
    clearTimeout(this.timer);
    this.message.set(message);
    this.timer = setTimeout(() => this.message.set(''), 3200);
  }
  stop(reason = '') {
    this.generation++;
    clearInterval(this.progress);
    this.buffered.set(0);
    this.camera?.stop();
    this.camera = undefined;
    this.cameraState.set(reason);
  }
  async start() {
    this.stop();
    const token = this.generation;
    this.cameraState.set('Conectando…');
    try {
      const source = await this.cameraAdapter.start!();
      if (token !== this.generation) return;
      const camera = (this.camera = source);
      const audio = await camera.start(() => this.stop('Se perdió la cámara. Vuelve a activarla.'));
      if (token !== this.generation) return;
      this.progress = setInterval(
        () => this.buffered.set(Math.min(30, camera.bufferedSeconds)),
        500,
      );
      this.cameraState.set(audio ? 'Grabando con audio' : 'Grabando sin audio');
    } catch {
      if (token === this.generation)
        this.stop('Cámara no disponible. Revisa permisos o aporta un archivo.');
    }
  }
  async updateSource(source: string, url: string, offset: number) {
    const previous = this.settings();
    if (!previous || !(source === 'youtube' || source === 'file' || source === 'camera')) return;
    const sourceVideoId = source === 'youtube' ? youtubeId(url) : '';
    if (
      (source === 'youtube' && !sourceVideoId) ||
      (source !== 'camera' && (!Number.isFinite(offset) || Math.abs(offset) > 3600))
    ) {
      this.notify('Comprueba la URL y el desfase (±3600 s).');
      return;
    }
    const changed = source !== previous.sourceType || sourceVideoId !== previous.sourceVideoId;
    try {
      await this.store.configure(this.match(), {
        sourceType: source,
        sourceVideoId,
        originMs: changed ? Date.now() : previous.originMs,
        videoOffsetMs: source === 'camera' ? 0 : Math.round(offset * 1000),
      });
      if (changed) {
        this.stop();
        this.recording = undefined;
      }
      this.notify('Fuente actualizada para las próximas marcas.');
    } catch {
      this.notify('No se pudo actualizar la fuente.');
    }
  }
  async capture() {
    const now = Date.now();
    const settings = this.settings();
    if (!settings) return;
    const camera = this.camera;
    try {
      const clip = await this.store.capture(this.match(), settings, now);
      if (!clip) return;
      void this.store.sync.sync();
      if (clip.sourceType !== 'camera') {
        this.notify('Clip ' + clip.number + ' · Solo marcador');
        return;
      }
      if (!camera) {
        await this.store.change(clip, {
          status: 'marker',
          errorMessage: 'Cámara inactiva. Puedes aportar una grabación.',
        });
        this.notify('Solo marcador · Activa la cámara en Clips');
        return;
      }
      this.notify('Clip ' + clip.number + ' · Esperando señal');
      await this.render(clip, () => camera.snapshot(now));
    } catch {
      this.notify('Error al guardar el clip. Comprueba permisos y espacio.');
    }
  }
  async render(c: MatchClip, prepare: () => Promise<() => Promise<Blob>>, end = c.sourceEndMs) {
    const ok = await this.injector.get(CaptureClipService).generate(c, prepare, end);
    this.notify('Clip ' + c.number + (ok ? ' · Disponible' : ' · Error. Consulta Clips.'));
  }
  async fromFile(c: MatchClip, end: number) {
    const file = this.recording;
    if (!file || !Number.isFinite(end) || end < 30) {
      this.notify('Selecciona el archivo y un final de al menos 30 s.');
      return;
    }
    try {
      await this.store.access.assertCanWrite(this.match().teamId);
      await this.render(
        c,
        async () => () => this.fileAdapter.trim!(file, end),
        Math.round(end * 1000),
      );
    } catch {
      this.notify('No se pudo guardar el clip.');
    }
  }
  async edit(c: MatchClip, patch: Parameters<VideoClipsStore['change']>[1]) {
    try {
      await this.store.access.assertCanWrite(this.match().teamId);
      await this.store.change(c, patch);
    } catch {
      this.notify('No se pudo actualizar el clip.');
    }
  }
}
