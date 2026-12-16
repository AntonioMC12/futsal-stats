import {
  Component,
  computed,
  effect,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { Match } from '../../../shared/models/match';
import { LiveMatchStore } from '../../live-match/application/live-match.store';
import { VideoClipsStore } from '../application/video-clips.store';
import { Broadcast, broadcastLink, parseBroadcast } from '../domain/broadcast';
import { BroadcastFrame } from './broadcast-frame';

type Mode = 'closed' | 'split' | 'mini' | 'wide';
@Component({
  selector: 'app-live-video',
  imports: [BroadcastFrame],
  templateUrl: './live-video.html',
  styleUrl: './live-video.scss',
  host: {
    '[attr.data-view]': 'mode()',
    '[class.right]': 'right()',
    '[class.bottom]': 'bottom()',
    '(document:keydown.escape)': 'escape()',
  },
})
export class LiveVideo {
  readonly match = input.required<Match>();
  readonly stats = output<void>();
  readonly mode = signal<Mode>('closed');
  readonly right = signal(false);
  readonly bottom = signal(false);
  readonly editing = signal(false);
  readonly source = signal<Broadcast | null>(null);
  readonly link = computed(() => (this.source() ? broadcastLink(this.source()!) : ''));
  readonly notice = signal('');
  readonly fallback = signal('');
  readonly frame = viewChild(BroadcastFrame);
  private store = inject(LiveMatchStore);
  private injector = inject(Injector);
  private db = inject(FutsalStatsDb, { optional: true });
  private id = computed(() => this.match().id);
  private revision = 0;
  private typing = false;
  private previous: Mode = 'split';
  constructor() {
    effect(() => {
      const id = this.id();
      this.close();
      this.source.set(null);
      const rev = ++this.revision;
      if (!this.db?.video) return;
      const { sync, sessionLinks } = this.injector.get(VideoClipsStore);
      const temporary = sessionLinks.get(id);
      if (temporary) {
        this.source.set(temporary);
        this.notice.set('El enlace solo estará disponible en esta sesión.');
        return;
      }
      const read = async () => {
        const row = await this.db!.video.get(id);
        if (rev !== this.revision || row?.kind !== 'setup') return;
        const value = parseBroadcast(broadcastLink(row));
        if (value && (this.mode() === 'closed' || (!this.source() && !this.typing))) {
          this.source.set(value);
          this.editing.set(false);
        }
      };
      void read()
        .then(() => sync.sync(id))
        .then(read)
        .catch(() => {});
    });
  }
  protectDraft() {
    this.typing = true;
  }
  toggle() {
    if (this.mode() !== 'closed') {
      this.close();
      return;
    }
    this.editing.set(!this.source());
    this.mode.set('split');
  }
  close() {
    this.typing = false;
    this.mode.set('closed');
    this.notice.set('');
    this.fallback.set('');
    this.editing.set(false);
  }
  escape() {
    if (this.mode() === 'wide') this.mode.set(this.previous);
  }
  expand() {
    this.previous = this.mode();
    this.mode.set('wide');
  }
  move() {
    if (this.right()) this.bottom.update((b) => !b);
    this.right.update((v) => !v);
  }
  async open(url: string) {
    const source = parseBroadcast(url);
    if (!source) {
      this.notice.set('Enlace no válido. Usa YouTube o RFAF TV con https://');
      return;
    }
    const rev = ++this.revision;
    if (broadcastLink(source) !== this.link()) this.source.set(source);
    this.editing.set(false);
    this.notice.set('');
    if (!this.db) return;
    try {
      await this.injector.get(VideoClipsStore).configure(this.match(), source);
    } catch {
      if (rev === this.revision)
        this.notice.set('El enlace solo estará disponible en esta sesión.');
    }
  }
  async copy() {
    const m = this.match(),
      score = this.store.score(),
      fouls = this.store.currentPeriodFouls();
    const players = Object.values(this.store.statistics().players);
    const sum = (field: 'shotsTotal' | 'shotsOnTarget' | 'saves') =>
      players.reduce((n, p) => n + (p[field] ?? 0), 0);
    const text = [
      m.homeTeam.name + ' ' + score.home + ' – ' + score.away + ' ' + m.awayTeam.name,
      'Periodo ' +
        m.currentPeriod +
        ' · ' +
        this.store.formattedClock() +
        ' restantes · ' +
        (m.status === 'halftime'
          ? 'Descanso'
          : m.status === 'finished'
            ? 'Finalizado'
            : this.store.clockRunning()
              ? 'En juego'
              : 'Detenido'),
      'Faltas acumuladas del periodo ' + fouls.home + ' – ' + fouls.away,
      'En pista ' +
        (this.store
          .currentLineup()
          .map((p) => '#' + p.number)
          .join(', ') || 'Sin definir'),
      ...(m.statisticsSchemaVersion === 2
        ? [
            'Disparos propios ' +
              sum('shotsTotal') +
              ' · A puerta ' +
              sum('shotsOnTarget') +
              ' · Paradas ' +
              sum('saves'),
          ]
        : []),
    ].join('\n');
    this.fallback.set('');
    try {
      await navigator.clipboard.writeText(text);
      this.notice.set('Contexto copiado. Pégalo junto al vídeo en ChatGPT.');
    } catch {
      this.fallback.set(text);
      this.notice.set('Selecciona el texto para copiarlo manualmente.');
    }
  }
}
