import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { formatGameClock } from '../../../core/clock/match-clock';
import { Match } from '../../../shared/models/match';
import { MatchClip } from '../domain/match-clip';
import { ClipPlayer } from './clip-player';

@Component({
  selector: 'app-match-clips',
  imports: [ClipPlayer],
  template: `
    @if (clips().length) {
      <details>
        <summary>Clips locales anteriores ({{ clips().length }})</summary>
        @for (c of clips(); track c.id) {
          <article>
            #{{ c.number }} · {{ c.period }}P · {{ clock(c.matchClockMs) }}
            <app-clip-player
              [clip]="c"
              [match]="match()"
              (failed)="error.set(true)"
              (missing)="error.set(true)"
            />
          </article>
        }
        @if (error()) {
          <p role="status">No se pudo abrir o compartir el archivo local.</p>
        }
      </details>
    }
  `,
  styles:
    'summary{cursor:pointer;padding:1rem 0}article{padding:.75rem 0;border-top:1px solid var(--ds-border)}',
})
export class MatchClips {
  readonly match = input.required<Match>();
  readonly clips = signal<MatchClip[]>([]);
  readonly error = signal(false);
  readonly clock = formatGameClock;
  private db = inject(FutsalStatsDb, { optional: true });
  private id = computed(() => this.match().id);
  constructor() {
    effect((cleanup) => {
      const id = this.id(),
        db = this.db;
      if (!db?.clipFiles) return;
      let active = true;
      cleanup(() => {
        active = false;
      });
      this.clips.set([]);
      void db.clipFiles
        .where('matchId')
        .equals(id)
        .primaryKeys()
        .then((keys) => db.video.bulkGet(keys))
        .then((rows) => {
          if (active)
            this.clips.set(
              rows
                .filter((r): r is MatchClip => r?.kind === 'clip' && !r.deleted)
                .sort((a, b) => b.capturedAt - a.capturedAt),
            );
        })
        .catch(() => {
          if (active) this.error.set(true);
        });
    });
  }
}
