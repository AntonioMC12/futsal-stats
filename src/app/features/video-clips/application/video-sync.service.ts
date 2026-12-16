import { inject, Injectable, signal } from '@angular/core';
import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { SupabaseClientService } from '../../../core/cloud/supabase-client.service';
import { VideoMetadata } from '../domain/match-clip';

export function remoteRow(record: VideoMetadata) {
  const metadata: VideoMetadata = { ...record, dirty: 0 };
  if (metadata.kind === 'clip') {
    metadata.status = 'marker';
    metadata.errorMessage = '';
  }
  return { id: record.id, match_id: record.matchId, updated_ms: record.updatedAt, metadata };
}

// Independent outbox: video failures must never delay a match or its integrity manifest.
@Injectable({ providedIn: 'root' })
export class VideoSyncService {
  private db = inject(FutsalStatsDb);
  private client = inject(SupabaseClientService).client;
  private queue = Promise.resolve();
  readonly failed = signal(false);
  sync(matchId?: string) {
    if (!this.client) return Promise.resolve();
    this.queue = this.queue
      .then(async () => {
        const client = this.client!;
        const dirty = await this.db.video.where('dirty').equals(1).toArray();
        const ids = new Set(dirty.map((r) => r.matchId));
        if (matchId) ids.add(matchId);
        let failed = false;
        for (const id of ids) {
          try {
            const pending = dirty.filter((r) => r.matchId === id);
            if (pending.length) {
              const { error } = await client.from('match_video').upsert(pending.map(remoteRow));
              if (error) throw error;
            }
            const { data, error } = await client.from('match_video').select('*').eq('match_id', id);
            if (error) throw error;
            await this.db.transaction('rw', this.db.video, this.db.clipFiles, async () => {
              for (const row of data) {
                const incoming: VideoMetadata = {
                  ...row.metadata,
                  id: row.id,
                  matchId: id,
                  updatedAt: row.updated_ms,
                  dirty: 0,
                };
                if (
                  !['camera', 'youtube', 'file', 'rfaf'].includes(incoming.sourceType) ||
                  (incoming.kind === 'setup') !== (row.id === id)
                )
                  continue;
                const old = await this.db.video.get(row.id);
                if (old && old.matchId !== id) continue;
                if (
                  old &&
                  !old.dirty &&
                  old.updatedAt === incoming.updatedAt &&
                  incoming.kind === 'clip' &&
                  !incoming.deleted
                )
                  continue;
                const removed = incoming.kind === 'clip' && incoming.deleted;
                if (!removed && old?.kind === 'clip' && old.deleted) continue;
                if (
                  !removed &&
                  old &&
                  (old.updatedAt > incoming.updatedAt ||
                    (old.dirty &&
                      !pending.some((p) => p.id === old.id && p.updatedAt === old.updatedAt)))
                )
                  continue;
                if (incoming.kind === 'clip') {
                  if (removed) await this.db.clipFiles.delete(row.id);
                  incoming.status = old?.kind === 'clip' ? old.status : 'marker';
                  incoming.errorMessage = old?.kind === 'clip' ? old.errorMessage : '';
                }
                await this.db.video.put(incoming);
              }
            });
          } catch {
            failed = true;
          }
        }
        this.failed.set(failed);
      })
      .catch(() => {
        this.failed.set(true);
      });
    return this.queue;
  }
}
