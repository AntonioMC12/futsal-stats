import { VideoSyncService } from '../../features/video-clips/application/video-sync.service';
import { computed, DestroyRef, effect, inject, Injectable, Injector, signal } from '@angular/core';
import { CLOUD_CONFIG } from '../cloud/cloud.config';
import { CloudFoundationService } from '../cloud/cloud-foundation.service';
import { FutsalStatsDb } from '../persistence/local/futsal-stats.db';
import {
  toLocalMatchEventRecord,
  toLocalMatchRecord,
  toLocalPlayerProfileRecord,
  toLocalPlayerRecord,
  toLocalTeamRecord,
} from '../persistence/local/local-record-mappers';
import { enqueueSyncOperation, retryDelayMs } from './sync-queue';
import { operationLabel, SyncFailure, SyncOperation, SyncQueueRecord } from './sync-operation';
import { NetworkStatusService } from './network-status.service';
import { PermanentSyncError, RemoteSyncSnapshot, SyncRemoteGateway } from './sync-remote.gateway';
import { RAVI_STRATEGY } from '../../features/strategies/data/ravi.strategy';
import { LocalStrategyRecord } from '../persistence/local/local-records';
import { AuthService } from '../auth/auth.service';
import { saveFinalMatchSnapshot } from './final-match-snapshot';

export type OfflineSyncState = 'disabled' | 'idle' | 'offline' | 'syncing' | 'error';

const MAX_ATTEMPTS = 5;

@Injectable()
export class OfflineSyncService {
  private readonly config = inject(CLOUD_CONFIG);
  private readonly cloud = inject(CloudFoundationService);
  private readonly db = inject(FutsalStatsDb);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly network = inject(NetworkStatusService);
  private readonly auth = inject(AuthService);
  private running: Promise<void> | null = null;
  private rerun: Promise<void> | null = null;
  private destroyed = false;
  private isolatedOrphanId: string | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly ready = signal(false);

  readonly state = signal<OfflineSyncState>(this.config.mode === 'cloud' ? 'idle' : 'disabled');
  readonly pendingCount = signal(0);
  readonly failedCount = signal(0);
  readonly failures = signal<readonly SyncFailure[]>([]);
  readonly error = signal<string | null>(null);
  readonly lastSyncedAt = signal<number | null>(null);
  readonly revokedTeamIds = signal<readonly string[]>([]);
  readonly online = this.network.online.asReadonly();
  readonly hasProblems = computed(() => this.failedCount() > 0);
  readonly statusLabel = computed(() => {
    if (this.config.mode !== 'cloud') return 'Solo en este dispositivo';
    if (!this.online()) return `Sin conexión · ${this.pendingCount()} pendiente(s)`;
    if (this.state() === 'offline')
      return `Nube no disponible · ${this.pendingCount()} pendiente(s)`;
    if (this.state() === 'syncing') return 'Sincronizando…';
    if (this.failedCount() > 0) return `${this.failedCount()} error(es) de sincronización`;
    if (this.pendingCount() > 0) return `${this.pendingCount()} cambio(s) pendiente(s)`;
    if (this.state() === 'error') return 'No se pudo actualizar la caché';
    return 'Sincronizado';
  });

  constructor() {
    effect(() => {
      if (!this.ready() || this.config.mode !== 'cloud') return;
      if (this.online()) this.requestSync();
      else this.state.set('offline');
    });
    if (typeof document !== 'undefined') {
      const onVisible = () => {
        if (document.visibilityState === 'visible') this.requestSync();
      };
      document.addEventListener('visibilitychange', onVisible);
      this.destroyRef.onDestroy(() => document.removeEventListener('visibilitychange', onVisible));
    }
    const onFocus = () => this.requestSync();
    globalThis.addEventListener?.('focus', onFocus);
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      globalThis.removeEventListener?.('focus', onFocus);
      this.clearRetryTimer();
    });
  }

  async initialize(): Promise<void> {
    if (this.config.mode !== 'cloud') return;
    await this.isolateOrphanedIdentity();
    await this.recoverUnqueuedChanges();
    await this.refreshSummary();
    this.ready.set(true);
    if (this.online()) await this.syncNow();
    else this.state.set('offline');
  }

  requestSync(): void {
    if (this.destroyed) return;
    if (this.config.mode !== 'cloud' || !this.online()) {
      void this.refreshSummary().catch(() => undefined);
      return;
    }
    queueMicrotask(() => {
      if (!this.destroyed) void this.syncNow().catch(() => undefined);
    });
  }

  syncNow(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    if (this.running) {
      this.rerun ??= this.running.then(() => {
        this.rerun = null;
        return this.syncNow();
      });
      return this.rerun;
    }
    this.running = this.runSync().finally(() => (this.running = null));
    return this.running;
  }

  async refreshAfterAccessChange(): Promise<void> {
    if (this.running) await this.running;
    await this.refreshSummary();
    if (this.failedCount() > 0) {
      await this.retryFailed();
      return;
    }
    await this.syncNow();
    if (this.pendingCount() > 0 && this.online()) await this.syncNow();
  }

  async isolateOrphanedIdentity(): Promise<void> {
    const orphanedId = this.auth.orphanedUserId();
    if (!orphanedId || this.isolatedOrphanId === orphanedId) return;
    await this.db.teams.toCollection().modify({ accessRevoked: true });
    this.isolatedOrphanId = orphanedId;
  }

  async retryFailed(): Promise<void> {
    const now = Date.now();
    await this.db.transaction(
      'rw',
      [
        this.db.syncQueue,
        this.db.teams,
        this.db.players,
        this.db.playerProfiles,
        this.db.matches,
        this.db.events,
        this.db.strategies,
        this.db.playerPhotos,
      ],
      async () => {
        const failed = await this.db.syncQueue.where('status').equals('failed').toArray();
        for (const item of failed) {
          await this.db.syncQueue.update(item.id, {
            status: 'pending',
            attempts: 0,
            nextAttemptAt: now,
            lastError: null,
            updatedAt: now,
          });
          await this.markOperation(item.operation, 'pending');
        }
      },
    );
    await this.refreshSummary();
    await this.syncNow();
  }

  private async runSync(): Promise<void> {
    this.clearRetryTimer();
    if (!this.auth.remotelyVerified()) {
      try {
        await this.auth.ensureValidDeviceIdentity();
      } catch {
        this.state.set('offline');
        this.scheduleRecoveryRetry();
        return;
      }
    }
    await this.isolateOrphanedIdentity();
    await this.refreshSummary();
    if (!this.online()) {
      this.state.set('offline');
      return;
    }
    if (this.cloud.status() !== 'connected') await this.cloud.initialize();
    if (this.cloud.status() !== 'connected') {
      this.state.set('offline');
      this.scheduleRecoveryRetry();
      return;
    }

    this.state.set('syncing');
    this.error.set(null);
    let stoppedByFailure = false;
    while (this.online() && !this.auth.reenrollmentRequired()) {
      const item = await this.nextReadyItem();
      if (!item) break;
      try {
        await this.remote.push(item.operation);
        await this.complete(item);
      } catch (error) {
        if ((error as { status?: number } | null)?.status === 401)
          this.auth.remotelyVerified.set(false);
        await this.fail(item, error);
        stoppedByFailure = true;
        break;
      }
    }

    await this.refreshSummary();
    try {
      await this.cacheRemoteSnapshot(await this.remote.pull());
      this.lastSyncedAt.set(Date.now());
      void this.injector.get(VideoSyncService).sync();
      this.state.set(stoppedByFailure || this.failedCount() > 0 ? 'error' : 'idle');
    } catch (error) {
      this.error.set(errorMessage(error));
      this.state.set('error');
    }
    await this.scheduleNextAttempt();
  }

  private async nextReadyItem(): Promise<SyncQueueRecord | undefined> {
    const now = Date.now();
    const items = await this.db.syncQueue
      .where('[status+nextAttemptAt]')
      .between(['pending', 0], ['pending', now])
      .sortBy('createdAt');
    items.sort(
      (a, b) =>
        Number(a.operation.kind === 'match-integrity-manifest') -
          Number(b.operation.kind === 'match-integrity-manifest') || a.createdAt - b.createdAt,
    );
    for (const item of items) {
      const team = await this.db.teams.get(item.operation.teamId);
      if (team && !team.accessRevoked) return item;
    }
    return undefined;
  }

  private async complete(item: SyncQueueRecord): Promise<void> {
    await this.db.transaction(
      'rw',
      [
        this.db.syncQueue,
        this.db.teams,
        this.db.players,
        this.db.playerProfiles,
        this.db.matches,
        this.db.events,
        this.db.strategies,
        this.db.playerPhotos,
      ],
      async () => {
        const current = await this.db.syncQueue.get(item.id);
        if (!current || current.updatedAt !== item.updatedAt) return;
        await this.markOperation(item.operation, 'synced');
        await this.db.syncQueue.delete(item.id);
      },
    );
  }

  private async fail(item: SyncQueueRecord, error: unknown): Promise<void> {
    const attempts = item.attempts + 1;
    const unauthorized = (error as { status?: number } | null)?.status === 401;
    const permanent = isPermanent(error) || (!unauthorized && attempts >= MAX_ATTEMPTS);
    const now = Date.now();
    const message = errorMessage(error);
    this.error.set(message);
    await this.db.transaction(
      'rw',
      [
        this.db.syncQueue,
        this.db.teams,
        this.db.players,
        this.db.playerProfiles,
        this.db.matches,
        this.db.events,
        this.db.strategies,
        this.db.playerPhotos,
      ],
      async () => {
        const current = await this.db.syncQueue.get(item.id);
        if (!current || current.updatedAt !== item.updatedAt) return;
        await this.db.syncQueue.update(item.id, {
          status: permanent ? 'failed' : 'pending',
          attempts,
          nextAttemptAt: permanent ? now : now + retryDelayMs(attempts),
          lastError: message,
          updatedAt: now,
        });
        await this.markOperation(item.operation, permanent ? 'failed' : 'pending');
      },
    );
  }

  private async markOperation(
    operation: SyncOperation,
    status: 'pending' | 'synced' | 'failed',
  ): Promise<void> {
    switch (operation.kind) {
      case 'team-upsert':
        await this.db.teams.update(operation.entityId, {
          syncStatus: status,
          ...(status === 'synced' ? { everSynced: true } : {}),
        });
        return;
      case 'player-upsert':
        await this.db.players.update(operation.entityId, { syncStatus: status });
        return;
      case 'player-profile-upsert':
        await this.db.playerProfiles.update(operation.entityId, { syncStatus: status });
        return;
      case 'match-upsert':
        await this.db.matches.update(operation.entityId, { syncStatus: status });
        return;
      case 'match-events-commit':
        await this.db.matches.update(operation.entityId, { syncStatus: status });
        await this.db.events.bulkUpdate(
          operation.events.map((event) => ({ key: event.id, changes: { syncStatus: status } })),
        );
        return;
      case 'match-event-update':
        await this.db.matches.update(operation.match.id, { syncStatus: status });
        await this.db.events.update(operation.event.id, { syncStatus: status });
        return;
      case 'match-delete':
        return;
      case 'match-integrity-manifest':
        return;
      case 'strategy-upsert':
      case 'strategy-delete':
        await this.db.strategies.update(operation.entityId, { syncStatus: status });
        return;
      case 'photo-upload':
        await this.db.playerPhotos.update(operation.ref.storageKey, { syncStatus: status });
        return;
      case 'photo-delete':
        return;
    }
  }

  private async recoverUnqueuedChanges(): Promise<void> {
    await this.db.transaction(
      'rw',
      [
        this.db.teams,
        this.db.players,
        this.db.playerProfiles,
        this.db.matches,
        this.db.events,
        this.db.strategies,
        this.db.playerPhotos,
        this.db.syncQueue,
        this.db.matchIntegrity,
      ],
      async () => {
        const existingKeys = new Set(
          (await this.db.syncQueue.toArray()).map((item) => item.dedupeKey),
        );
        for (const record of await this.db.teams.where('syncStatus').equals('pending').toArray()) {
          if (!existingKeys.has(`team:${record.id}`)) {
            const { deletedAt: _, revision: __, syncStatus: ___, ...team } = record;
            await enqueueSyncOperation(this.db.syncQueue, {
              kind: 'team-upsert',
              teamId: team.id,
              entityId: team.id,
              team,
            });
          }
        }
        for (const record of await this.db.players
          .where('syncStatus')
          .equals('pending')
          .toArray()) {
          if (!existingKeys.has(`player:${record.id}`)) {
            const {
              createdAt: _,
              updatedAt: __,
              deletedAt: ___,
              revision: ____,
              syncStatus: _____,
              ...player
            } = record;
            await enqueueSyncOperation(this.db.syncQueue, {
              kind: 'player-upsert',
              teamId: player.teamId,
              entityId: player.id,
              player,
            });
          }
        }
        for (const record of await this.db.playerProfiles
          .where('syncStatus')
          .equals('pending')
          .toArray()) {
          if (!existingKeys.has(`player-profile:${record.playerId}`)) {
            const { deletedAt: _, revision: __, syncStatus: ___, ...profile } = record;
            await enqueueSyncOperation(this.db.syncQueue, {
              kind: 'player-profile-upsert',
              teamId: profile.teamId,
              entityId: profile.playerId,
              profile,
            });
          }
        }
        for (const record of await this.db.matches.toArray()) {
          const eventRecords = await this.db.events.where('matchId').equals(record.id).toArray();
          const pendingEvents = eventRecords.filter((event) => event.syncStatus !== 'synced');
          if (
            record.status === 'finished' &&
            !(await this.db.matchIntegrity.get(record.id)) &&
            (pendingEvents.length > 0 || existingKeys.has(`match-events:${record.id}`))
          ) {
            await saveFinalMatchSnapshot(this.db, record);
          }
          const { deletedAt: _, revision: __, syncStatus: ___, ...match } = record;
          if (pendingEvents.length > 0 && !existingKeys.has(`match-events:${record.id}`)) {
            const events = pendingEvents.map(
              ({
                createdAt: _a,
                updatedAt: _b,
                deletedAt: _c,
                revision: _d,
                syncStatus: _e,
                ...event
              }) => event,
            );
            await enqueueSyncOperation(this.db.syncQueue, {
              kind: 'match-events-commit',
              teamId: match.teamId,
              entityId: match.id,
              match,
              events,
            });
          } else if (
            record.syncStatus === 'pending' &&
            !existingKeys.has(`match:${record.id}`) &&
            !existingKeys.has(`match-events:${record.id}`)
          ) {
            await enqueueSyncOperation(this.db.syncQueue, {
              kind: 'match-upsert',
              teamId: match.teamId,
              entityId: match.id,
              match,
              createOnly: false,
            });
          }
        }
        for (const snapshot of await this.db.matchIntegrity.toArray()) {
          if (
            snapshot.status === 'verified' ||
            existingKeys.has(`match-integrity:${snapshot.matchId}`)
          )
            continue;
          await enqueueSyncOperation(this.db.syncQueue, {
            kind: 'match-integrity-manifest',
            teamId: snapshot.teamId,
            entityId: snapshot.matchId,
            snapshot,
          });
        }
        for (const record of await this.db.strategies.toArray()) {
          const local = record as LocalStrategyRecord;
          if (
            (local.id === RAVI_STRATEGY.id && local.updatedAt === RAVI_STRATEGY.updatedAt) ||
            local.syncStatus === 'synced'
          )
            continue;
          if (existingKeys.has(`strategy:${local.id}`)) continue;
          await enqueueSyncOperation(
            this.db.syncQueue,
            local.deletedAt
              ? { kind: 'strategy-delete', teamId: local.teamId, entityId: local.id }
              : {
                  kind: 'strategy-upsert',
                  teamId: local.teamId,
                  entityId: local.id,
                  strategy: local,
                },
          );
        }
        for (const photo of await this.db.playerPhotos.toArray()) {
          const profile = await this.db.playerProfiles.get(photo.playerId);
          if (
            profile?.photoRef?.storageKey !== photo.storageKey ||
            profile.photoRef.updatedAt !== photo.updatedAt
          )
            continue;
          if (photo.syncStatus === 'synced' || existingKeys.has(`photo:${photo.storageKey}`))
            continue;
          await enqueueSyncOperation(this.db.syncQueue, {
            kind: 'photo-upload',
            teamId: photo.teamId,
            entityId: photo.playerId,
            ref: {
              storageKey: photo.storageKey,
              mimeType: photo.mimeType,
              updatedAt: photo.updatedAt,
            },
          });
        }
      },
    );
  }

  private async cacheRemoteSnapshot(snapshot: RemoteSyncSnapshot): Promise<void> {
    const now = Date.now();
    const authorizedIds = new Set(snapshot.teams.map((team) => team.id));
    const revoked: string[] = [];
    await this.db.transaction(
      'rw',
      [
        this.db.teams,
        this.db.players,
        this.db.playerProfiles,
        this.db.matches,
        this.db.events,
        this.db.strategies,
      ],
      async () => {
        for (const local of await this.db.teams.toArray()) {
          if (authorizedIds.has(local.id) || local.accessRevoked) continue;
          if (local.syncStatus !== 'synced' && !local.everSynced) continue;
          await this.db.teams.update(local.id, { accessRevoked: true });
          revoked.push(local.id);
        }
        for (const team of snapshot.teams) {
          const local = await this.db.teams.get(team.id);
          if (local && local.syncStatus !== 'synced') {
            await this.db.teams.update(team.id, { accessRevoked: false });
            continue;
          }
          await this.db.teams.put({
            ...toLocalTeamRecord(team, local),
            syncStatus: 'synced',
            everSynced: true,
          });
        }
        for (const player of snapshot.players) {
          const local = await this.db.players.get(player.id);
          if (local && local.syncStatus !== 'synced') continue;
          await this.db.players.put({
            ...toLocalPlayerRecord(player, now, local),
            syncStatus: 'synced',
          });
        }
        for (const profile of snapshot.profiles) {
          const local = await this.db.playerProfiles.get(profile.playerId);
          if (local && local.syncStatus !== 'synced') continue;
          await this.db.playerProfiles.put({
            ...toLocalPlayerProfileRecord(profile, local),
            syncStatus: 'synced',
          });
        }
        for (const match of snapshot.matches) {
          const local = await this.db.matches.get(match.id);
          if (local && local.syncStatus !== 'synced') continue;
          await this.db.matches.put({ ...toLocalMatchRecord(match, local), syncStatus: 'synced' });
        }
        for (const event of snapshot.events) {
          const local = await this.db.events.get(event.id);
          if (local && local.syncStatus !== 'synced') continue;
          await this.db.events.put({ ...toLocalMatchEventRecord(event), syncStatus: 'synced' });
        }
        for (const strategy of snapshot.strategies) {
          const local = (await this.db.strategies.get(strategy.id)) as
            LocalStrategyRecord | undefined;
          if (
            !strategy.deletedAt &&
            (local?.syncStatus === 'pending' || local?.syncStatus === 'failed')
          )
            continue;
          await this.db.strategies.put({ ...strategy, syncStatus: 'synced' });
        }
      },
    );
    if (revoked.length) this.revokedTeamIds.set(revoked);
  }

  private async refreshSummary(): Promise<void> {
    const [pending, failed] = await Promise.all([
      this.db.syncQueue.where('status').equals('pending').count(),
      this.db.syncQueue.where('status').equals('failed').toArray(),
    ]);
    this.pendingCount.set(pending);
    this.failedCount.set(failed.length);
    this.failures.set(
      failed.map((item) => ({
        id: item.id,
        label: operationLabel(item.operation),
        message: item.lastError ?? 'Error de sincronización',
        attempts: item.attempts,
      })),
    );
  }

  private async scheduleNextAttempt(): Promise<void> {
    this.clearRetryTimer();
    if (!this.online() || this.auth.reenrollmentRequired()) return;
    const next = await this.db.syncQueue.where('status').equals('pending').sortBy('nextAttemptAt');
    let ready: SyncQueueRecord | undefined;
    for (const item of next) {
      const team = await this.db.teams.get(item.operation.teamId);
      if (team && !team.accessRevoked) {
        ready = item;
        break;
      }
    }
    if (!ready) return;
    const delay = Math.max(0, ready.nextAttemptAt - Date.now());
    this.retryTimer = setTimeout(() => void this.syncNow().catch(() => undefined), delay);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRecoveryRetry(): void {
    this.clearRetryTimer();
    if (this.online())
      this.retryTimer = setTimeout(() => void this.syncNow().catch(() => undefined), 30_000);
  }

  private get remote(): SyncRemoteGateway {
    return this.injector.get(SyncRemoteGateway);
  }
}

function isPermanent(error: unknown): boolean {
  if (error instanceof PermanentSyncError) return true;
  const candidate = error as { code?: string; status?: number } | null;
  const code = candidate?.code ?? '';
  const status = candidate?.status ?? 0;
  return (
    code === '42501' ||
    (/^2[23]/.test(code) && code !== '23505') ||
    [400, 403, 404].includes(status)
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  const candidate = error as { message?: unknown } | null;
  return typeof candidate?.message === 'string' ? candidate.message : 'Error de sincronización';
}
