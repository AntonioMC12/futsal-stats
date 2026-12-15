import 'fake-indexeddb/auto';
import { TestBed } from '@angular/core/testing';
import Dexie from 'dexie';
import { Match } from '../../../shared/models/match';
import { FutsalStatsDb } from '../../../core/persistence/local/futsal-stats.db';
import { TeamAccessService } from '../../../core/team-workspace/team-access.service';
import { SupabaseClientService } from '../../../core/cloud/supabase-client.service';
import { clipName, mark, VideoSettings, youtubeId } from '../domain/match-clip';
import { VideoClipsStore } from './video-clips.store';
import { remoteRow } from './video-sync.service';
import { CaptureClipService } from './capture-clip.service';
import { MatchClips } from '../ui/match-clips';

const match = {
  id: 'match',
  teamId: 'team',
  homeTeam: { name: 'A/B' },
  awayTeam: { name: 'Sala' },
  currentPeriod: 1,
  status: 'firstHalf',
  clock: { periodDurationMs: 1200000, remainingMs: 760000, running: true, startedAtEpochMs: 54000 },
} as Match;
const settings: VideoSettings = {
  sourceType: 'youtube',
  originMs: 1000,
  videoOffsetMs: 5000,
  sourceVideoId: 'abcdefghijk',
};

describe('Vídeo del partido', () => {
  let db: FutsalStatsDb;
  let store: VideoClipsStore;
  const upsert = vi.fn();
  const eq = vi.fn();
  beforeEach(async () => {
    await Dexie.delete('futsal-stats');
    upsert.mockReset().mockResolvedValue({ error: null });
    eq.mockReset().mockResolvedValue({ data: [], error: null });
    TestBed.configureTestingModule({
      providers: [
        FutsalStatsDb,
        { provide: TeamAccessService, useValue: { assertCanWrite: vi.fn() } },
        {
          provide: SupabaseClientService,
          useValue: { client: { from: () => ({ upsert, select: () => ({ eq }) }) } },
        },
      ],
    });
    db = TestBed.inject(FutsalStatsDb);
    store = TestBed.inject(VideoClipsStore);
  });
  afterEach(async () => {
    await store.sync.sync();
    TestBed.resetTestingModule();
    db.close();
  });
  it('compensa el desfase sin usar el reloj deportivo para el intervalo', () => {
    const c = mark(match, settings, 60000, 3);
    expect(c).toMatchObject({
      sourceStartMs: 24000,
      sourceEndMs: 54000,
      matchClockMs: 754000,
      status: 'marker',
    });
    expect(clipName(match, c)).toBe('A-B-Sala_1P_12m34s_Clip03.mp4');
    expect(mark(match, settings, 8000, 4).sourceStartMs).toBeLessThan(0);
    expect(youtubeId('https://youtube.com/live/abcdefghijk?x=1')).toBe('abcdefghijk');
    expect(youtubeId('https://evil.com/watch?v=abcdefghijk')).toBe('');
  });
  it('persiste intervalos solapados, ignora el doble toque y no toca estadísticas', async () => {
    const before = structuredClone(match);
    const [first, duplicate, next] = await Promise.all(
      [60000, 60100, 61500].map((t) => store.capture(match, settings, t)),
    );
    expect(duplicate).toBeNull();
    expect(next?.number).toBe(2);
    expect(next!.sourceStartMs).toBeLessThan(first!.sourceEndMs);
    db.close();
    await db.open();
    expect(await db.video.get(first!.id)).toEqual(first);
    await store.change(
      first!,
      { status: 'available' },
      { id: first!.id, matchId: match.id, blob: new Blob(['mock']) },
    );
    await store.change(first!, { favorite: true });
    await store.change(first!, { deleted: true });
    expect(await db.clipFiles.count()).toBe(0);
    expect(await db.video.get(first!.id)).toMatchObject({ deleted: true });
    expect(match).toEqual(before);
    expect(await db.events.count()).toBe(0);
    expect(await db.matches.count()).toBe(0);
    expect(await db.syncQueue.count()).toBe(0);
  });
  it('reintenta sin subir el archivo ni anunciar disponibilidad remota', async () => {
    const c = (await store.capture(match, settings, 60000))!;
    upsert.mockResolvedValueOnce({ error: new Error('offline') });
    await store.sync.sync();
    expect(store.sync.failed()).toBe(true);
    expect((await db.video.get(c.id))?.dirty).toBe(1);
    const row = remoteRow({ ...c, status: 'available' });
    expect(row.metadata).toMatchObject({ status: 'marker' });
    eq.mockResolvedValue({ data: [row] });
    await store.sync.sync();
    expect(store.sync.failed()).toBe(false);
    expect(await db.video.get(c.id)).toMatchObject({ dirty: 0, status: 'marker' });
    expect(upsert).toHaveBeenLastCalledWith([row]);
  });
  it('recupera interrupciones y captura errores de codificación', async () => {
    const c = (await store.capture(match, { ...settings, sourceType: 'camera' }, 60000))!;
    await store.recover(match.id);
    expect(await db.video.get(c.id)).toMatchObject({ status: 'error' });
    const service = TestBed.inject(CaptureClipService);
    expect(
      await service.generate(c, async () => async () => {
        throw Error('codec');
      }),
    ).toBe(false);
    expect(await db.video.get(c.id)).toMatchObject({ status: 'error', errorMessage: 'codec' });
    expect(await db.clipFiles.count()).toBe(0);
  });
  it('no muestra controles en partidos sin vídeo y permite cambiar la fuente solo para marcas nuevas', async () => {
    const f = TestBed.createComponent(MatchClips);
    f.componentRef.setInput('match', match);
    f.componentRef.setInput('live', true);
    f.detectChanges();
    expect(f.nativeElement.querySelector('button')).toBeNull();
    await store.configure(match, settings);
    const previous = await store.capture(match, settings, 60000);
    await vi.waitFor(() => expect(f.componentInstance.settings()?.sourceType).toBe('youtube'));
    f.componentInstance.open.set(true);
    f.detectChanges();
    expect(f.nativeElement.querySelector('select').value).toBe('youtube');
    await f.componentInstance.updateSource('youtube', 'https://youtu.be/abcdefghijk', 7);
    expect(await db.video.get(match.id)).toMatchObject({ videoOffsetMs: 7000, originMs: 1000 });
    await f.componentInstance.updateSource('camera', '', 7);
    expect(await db.video.get(match.id)).toMatchObject({ sourceType: 'camera', videoOffsetMs: 0 });
    expect(await db.video.get(previous!.id)).toMatchObject({
      sourceType: 'youtube',
      videoOffsetMs: 5000,
    });
    f.destroy();
  });
  it('registra desde el botón con una pulsación y sin modificar el reloj', async () => {
    await store.configure(match, settings);
    const f = TestBed.createComponent(MatchClips);
    f.componentRef.setInput('match', match);
    f.componentRef.setInput('live', true);
    f.detectChanges();
    await vi.waitFor(() => {
      f.detectChanges();
      expect(f.nativeElement.querySelector('.capture')).toBeTruthy();
    });
    const clock = structuredClone(match.clock);
    f.nativeElement.querySelector('.capture').click();
    await vi.waitFor(async () => expect(await db.video.count()).toBe(2));
    expect(match.clock).toEqual(clock);
    expect(await db.events.count()).toBe(0);
    f.destroy();
  });
});
