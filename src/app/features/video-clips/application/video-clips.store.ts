import { inject, Injectable } from '@angular/core';
import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { TeamAccessService } from '../../../core/team-workspace/team-access.service';
import { Match } from '../../../shared/models/match';
import { ClipFile, mark, MatchClip, VideoSettings, VideoSetup } from '../domain/match-clip';
import { VideoSyncService } from './video-sync.service';

@Injectable({ providedIn: 'root' })
export class VideoClipsStore {
  readonly db = inject(FutsalStatsDb);
  readonly sync = inject(VideoSyncService);
  readonly access = inject(TeamAccessService);
  readonly running = new Set<string>();

  async configure(match: Match, settings: VideoSettings) {
    await this.access.assertCanWrite(match.teamId);
    const setup: VideoSetup = {
      ...settings,
      kind: 'setup',
      id: match.id,
      matchId: match.id,
      updatedAt: Date.now(),
      dirty: 1,
    };
    await this.db.video.put(setup);
    void this.sync.sync();
  }
  async capture(match: Match, settings: VideoSettings, now: number) {
    const clip = mark(match, settings, now, 0);
    await this.access.assertCanWrite(match.teamId);
    return this.db.transaction('rw', this.db.video, async () => {
      const rows = await this.db.video.where('matchId').equals(match.id).toArray();
      for (const r of rows) {
        if (r.kind !== 'clip') continue;
        if (Math.abs(r.capturedAt - now) < 650) return null;
        clip.number = Math.max(clip.number, r.number);
      }
      clip.number++;
      await this.db.video.add(clip);
      return clip;
    });
  }
  async change(
    c: MatchClip,
    patch: Partial<
      Pick<
        MatchClip,
        'status' | 'errorMessage' | 'favorite' | 'deleted' | 'sourceStartMs' | 'sourceEndMs'
      >
    >,
    file?: ClipFile,
  ) {
    await this.db.transaction('rw', this.db.video, this.db.clipFiles, async () => {
      const row = await this.db.video.get(c.id);
      if (row?.kind !== 'clip' || row.deleted) return;
      if (patch.deleted) await this.db.clipFiles.delete(c.id);
      else if (file) await this.db.clipFiles.put(file);
      const shared =
        patch.deleted || patch.favorite !== undefined || patch.sourceEndMs !== undefined;
      await this.db.video.put({
        ...row,
        ...patch,
        ...(shared
          ? { updatedAt: Math.max(Date.now(), row.updatedAt + 1), dirty: 1 as const }
          : {}),
      });
    });
    if (patch.deleted || patch.favorite !== undefined || patch.sourceEndMs !== undefined)
      void this.sync.sync();
  }
  async recover(matchId: string) {
    const rows = await this.db.video.where('matchId').equals(matchId).toArray();
    for (const c of rows) {
      if (c.kind !== 'clip' || c.deleted || this.running.has(c.id)) continue;
      if (
        ['processing', 'pending', 'waiting'].includes(c.status) ||
        (c.status === 'available' && !(await this.db.clipFiles.get(c.id)))
      ) {
        await this.change(c, {
          status: 'error',
          errorMessage: 'Archivo ausente o proceso interrumpido. Selecciona la grabación original.',
        });
      }
    }
  }
}
