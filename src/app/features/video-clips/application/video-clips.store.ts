import { inject, Injectable } from '@angular/core';
import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { TeamAccessService } from '../../../core/team-workspace/team-access.service';
import { Match } from '../../../shared/models/match';
import { VideoSetup } from '../domain/match-clip';
import { Broadcast } from '../domain/broadcast';
import { VideoSyncService } from './video-sync.service';

@Injectable({ providedIn: 'root' })
export class VideoClipsStore {
  readonly db = inject(FutsalStatsDb);
  readonly sync = inject(VideoSyncService);
  readonly access = inject(TeamAccessService);

  readonly sessionLinks = new Map<string, Broadcast>();

  async configure(match: Match, settings: Broadcast) {
    this.sessionLinks.set(match.id, settings);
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
    if (this.sessionLinks.get(match.id) === settings) this.sessionLinks.delete(match.id);
    void this.sync.sync();
  }
}
