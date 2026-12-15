import { inject, Injectable } from '@angular/core';
import { MatchClip } from '../domain/match-clip';
import { VideoClipsStore } from './video-clips.store';
import { inspectVideo } from '../infrastructure/video-source.adapter';

@Injectable({ providedIn: 'root' })
export class CaptureClipService {
  private store = inject(VideoClipsStore);
  private queue = Promise.resolve();

  async generate(c: MatchClip, prepare: () => Promise<() => Promise<Blob>>, endMs = c.sourceEndMs) {
    if (this.store.running.has(c.id)) return false;
    this.store.running.add(c.id);
    try {
      await this.store.change(c, { status: 'waiting', errorMessage: '' });
      const render = await prepare();
      await this.store.change(c, { status: 'pending' });
      const job = this.queue.then(async () => {
        const row = await this.store.db.video.get(c.id);
        if (row?.kind !== 'clip' || row.deleted) return;
        await this.store.change(c, { status: 'processing' });
        const blob = await render();
        const thumbnail = await inspectVideo(blob);
        await this.store.change(
          c,
          {
            status: 'available',
            errorMessage: '',
            sourceEndMs: endMs,
            sourceStartMs: endMs - 30000,
          },
          { id: c.id, matchId: c.matchId, blob, thumbnail },
        );
      });
      this.queue = job.catch(() => undefined);
      await job;
      return true;
    } catch (e) {
      await this.store.change(c, {
        status: 'error',
        errorMessage: e instanceof Error ? e.message : 'No se pudo crear el MP4.',
      });
      return false;
    } finally {
      this.store.running.delete(c.id);
    }
  }
}
