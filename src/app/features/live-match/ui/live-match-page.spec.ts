import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { createMatchClock } from '../../../core/clock/match-clock';
import {
  MATCH_EVENT_REPOSITORY as MatchEventRepository,
  MATCH_REPOSITORY as MatchRepository,
  PLAYER_REPOSITORY as PlayerRepository,
} from '../../../core/persistence/persistence.tokens';
import { SystemNotificationService } from '../../../core/notifications/system-notification.service';
import { Match } from '../../../shared/models/match';
import { MatchEvent } from '../../../shared/models/match-event';
import { Player } from '../../../shared/models/player';
import { DeleteMatchService } from '../../matches/application/delete-match.service';
import { MatchCsvExportService } from '../../matches/application/match-csv-export.service';
import { OfflineSyncService } from '../../../core/sync/offline-sync.service';
import { LiveMatchStore } from '../application/live-match.store';
import { LiveMatchPage } from './live-match-page';

const players: Player[] = Array.from({ length: 6 }, (_, index) => ({
  id: `p${index + 1}`,
  teamId: 'team-1',
  number: index + 1,
  name: index === 5 ? 'Banquillo' : `Jugador ${index + 1}`,
  active: true,
}));

function activeMatch(): Match {
  return {
    id: 'match-1',
    teamId: 'team-1',
    homeTeam: { id: 'team-1', name: 'Inter', shortName: 'INT' },
    awayTeam: { name: 'Rival', shortName: 'RIV' },
    date: '2026-09-07',
    description: 'Partido amistoso',
    status: 'firstHalf',
    currentPeriod: 1,
    periodCount: 2,
    clock: createMatchClock(),
    squadPlayerIds: players.map((player) => player.id),
    startingLineupPlayerIds: players.slice(0, 5).map((player) => player.id),
    createdAt: 1,
    updatedAt: 1,
    statisticsSchemaVersion: 2,
  };
}

function lineupEvents(): MatchEvent[] {
  return players.slice(0, 5).map((player, index) => ({
    id: `entered-${player.id}`,
    matchId: 'match-1',
    type: 'PLAYER_ENTERED',
    playerId: player.id,
    period: 1,
    gameClockMs: 1_200_000,
    timestamp: index + 1,
    sequence: index + 1,
    undone: false,
  }));
}

function foulEvent(
  id: string,
  sequence: number,
  team: 'home' | 'away',
  options: {
    playerId?: string;
    opponentPlayerNumber?: number;
    action?: 'none' | 'yellow' | 'secondYellow' | 'directRed';
  } = {},
): MatchEvent {
  return {
    id,
    matchId: 'match-1',
    type: 'FOUL',
    team,
    playerId: options.playerId,
    opponentPlayerNumber: options.opponentPlayerNumber,
    accumulated: true,
    disciplinaryAction: options.action ?? 'none',
    periodFoulNumber: sequence - 5,
    period: 1,
    gameClockMs: 1_200_000 - sequence * 1_000,
    matchElapsedMs: sequence * 1_000,
    timestamp: sequence,
    sequence,
    undone: false,
  };
}

describe('LiveMatchPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function createPage(
    match = activeMatch(),
    initialEvents = lineupEvents(),
    sync?: Partial<OfflineSyncService>,
  ) {
    let persistedMatch = match;
    const persistedEvents = [...initialEvents];
    const committedEvents: MatchEvent[] = [];
    const csvExporter = {
      isExporting: signal(false),
      notice: signal<string | null>(null),
      error: signal<string | null>(null),
      export: vi.fn(async () => ({ ok: true as const, value: 'match.csv' })),
    };
    await TestBed.configureTestingModule({
      imports: [LiveMatchPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: MatchRepository, useValue: { get: async () => persistedMatch } },
        { provide: PlayerRepository, useValue: { listByIds: async () => players } },
        {
          provide: MatchEventRepository,
          useValue: {
            listByMatch: async () => [...persistedEvents],
            commit: async (updatedMatch: Match, events: MatchEvent[]) => {
              persistedMatch = updatedMatch;
              committedEvents.push(...events);
              persistedEvents.push(...events);
            },
            updateEvent: async (updatedMatch: Match, event: MatchEvent) => {
              persistedMatch = updatedMatch;
              const index = persistedEvents.findIndex(({ id }) => id === event.id);
              if (index < 0) throw new Error('event not found');
              persistedEvents[index] = event;
            },
          },
        },
        { provide: DeleteMatchService, useValue: { execute: async () => undefined } },
        { provide: MatchCsvExportService, useValue: csvExporter },
        ...(sync ? [{ provide: OfflineSyncService, useValue: sync }] : []),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(LiveMatchPage);
    fixture.componentRef.setInput('matchId', match.id);
    fixture.detectChanges();
    const store = fixture.debugElement.injector.get(LiveMatchStore);
    await vi.waitFor(() => expect(store.loading()).toBe(false));
    fixture.detectChanges();
    const notifications = TestBed.inject(SystemNotificationService);
    return { committedEvents, csvExporter, fixture, notifications, store };
  }

  it('mantiene el mismo reproductor al cambiar de vista sin escribir eventos ni tocar el reloj', async () => {
    const { fixture, store, committedEvents } = await createPage();
    const root: HTMLElement = fixture.nativeElement;
    const clock = structuredClone(store.match()!.clock);
    const click = (selector: string) => {
      root.querySelector<HTMLButtonElement>(selector)!.click();
      fixture.detectChanges();
    };
    click('.video-toggle');
    const field = root.querySelector<HTMLInputElement>('#stream-link')!;
    field.value = 'https://www.tv.rfaf.es/videos/detail/12848-rfaftv-6';
    click('app-live-video .primary');
    const frame = root.querySelector('iframe');
    expect(frame?.src).toContain('www.tv.rfaf.es/videos/detail/12848-rfaftv-6');
    click('app-live-video .bar button');
    expect(root.querySelector('app-live-video')?.getAttribute('data-view')).toBe('mini');
    click('app-live-video .expand');
    expect(root.querySelector('app-live-video')?.getAttribute('data-view')).toBe('wide');
    expect(root.querySelector('iframe')).toBe(frame);
    click('app-live-video .bar button');
    click('.video-toggle');
    expect(root.querySelector('iframe')).toBeNull();
    expect(store.match()!.clock).toEqual(clock);
    expect(committedEvents).toEqual([]);
  });
  it('limita los saltos de YouTube y libera el reproductor al cerrar', async () => {
    const seek = vi.fn();
    const destroy = vi.fn();
    vi.stubGlobal('YT', {
      Player: class {
        constructor(_: HTMLIFrameElement, options: { events: { onReady(): void } }) {
          options.events.onReady();
        }
        getDuration = () => 100;
        getCurrentTime = () => 45;
        seekTo = seek;
        playVideo = vi.fn();
        destroy = destroy;
      },
    });
    try {
      const { fixture } = await createPage();
      const root: HTMLElement = fixture.nativeElement;
      root.querySelector<HTMLButtonElement>('.video-toggle')!.click();
      fixture.detectChanges();
      root.querySelector<HTMLInputElement>('#stream-link')!.value = 'https://youtu.be/abcdefghijk';
      root.querySelector<HTMLButtonElement>('.entry button')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      root.querySelectorAll<HTMLButtonElement>('.transport button').forEach((b) => b.click());
      expect(seek.mock.calls.map(([time]) => time)).toEqual([0, 15, 35, 55, 99]);
      root.querySelector<HTMLButtonElement>('.video-toggle')!.click();
      fixture.detectChanges();
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('shows failed sync work and lets the operator retry it', async () => {
    const retryFailed = vi.fn().mockResolvedValue(undefined);
    const { fixture } = await createPage(activeMatch(), lineupEvents(), {
      state: signal('error'),
      online: signal(true),
      failedCount: signal(1),
      failures: signal([
        { id: 'q1', label: '1 acción de partido', message: 'Acceso revocado', attempts: 1 },
      ]),
      statusLabel: signal('1 error de sincronización'),
      retryFailed,
      syncNow: vi.fn().mockResolvedValue(undefined),
    } as unknown as OfflineSyncService);

    const indicator = fixture.nativeElement.querySelector(
      '.sync-state',
    ) as HTMLButtonElement | null;
    expect(indicator?.textContent).toContain('Reintentar');
    expect(indicator?.title).toContain('Acceso revocado');
    indicator?.click();
    expect(retryFailed).toHaveBeenCalledOnce();
  });

  describe('player match detail', () => {
    // jsdom has no native dialog top layer; focus trapping is also checked in Chromium.
    beforeEach(() => {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
        configurable: true,
        value: function (this: HTMLDialogElement) {
          this.open = true;
          this.querySelector<HTMLElement>('[autofocus]')?.focus();
        },
      });
      Object.defineProperty(HTMLDialogElement.prototype, 'close', {
        configurable: true,
        value: function (this: HTMLDialogElement) {
          this.open = false;
        },
      });
    });
    afterEach(() => {
      TestBed.resetTestingModule();
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
      vi.useRealTimers();
    });

    it.each([true, false])(
      'opens the selected player and preserves the clock (%s), data, scroll and focus',
      async (running) => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const { fixture, store } = await createPage();
        if (running) await store.startClock();
        (
          fixture.nativeElement.querySelectorAll('.match-nav button')[0] as HTMLButtonElement
        ).click();
        fixture.detectChanges();
        const content = fixture.nativeElement.querySelector('.overlay-content') as HTMLElement;
        content.scrollTop = 120;
        const trigger = fixture.nativeElement.querySelector(
          '.statistics-table .player-detail-trigger',
        ) as HTMLButtonElement;
        const match = store.match();
        const events = [...store.events()];
        trigger.focus();
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        const dialog = fixture.nativeElement.querySelector('.player-detail') as HTMLDialogElement;
        expect(dialog.open).toBe(true);
        expect(dialog.querySelector('h2')?.textContent).toContain('#1');
        expect(dialog.querySelector('h2')?.textContent).toContain('Jugador 1');
        expect(dialog.textContent).toContain('EN PISTA');
        expect(dialog.textContent).toContain('1.ª mitad');
        expect(dialog.textContent).toContain('2.ª mitad');
        await vi.advanceTimersByTimeAsync(2_200);
        fixture.detectChanges();
        expect(dialog.querySelector('.total-time dd')?.textContent).toBe(
          running ? '00:02' : '00:00',
        );
        expect(store.clockRunning()).toBe(running);
        expect(store.match()).toBe(match);
        expect(store.events()).toEqual(events);
        dialog.querySelector<HTMLButtonElement>('.close-detail')!.click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.player-detail')).toBeNull();
        expect(fixture.nativeElement.querySelector('.overlay-content')).toBe(content);
        expect(content.scrollTop).toBe(120);
        expect(document.activeElement).toBe(trigger);
        expect(store.clockRunning()).toBe(running);
        expect(store.events()).toEqual(events);
        fixture.destroy();
      },
    );

    it('opens from a row cell, renders substitutions and changes player without residual data', async () => {
      const { fixture, store } = await createPage();
      await store.makeSubstitution('p1', 'p6');
      (fixture.nativeElement.querySelectorAll('.match-nav button')[0] as HTMLButtonElement).click();
      fixture.detectChanges();
      const rows = fixture.nativeElement.querySelectorAll(
        '.statistics-table tbody tr',
      ) as NodeListOf<HTMLTableRowElement>;
      rows[0]!.querySelector('td')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      const dialog = fixture.nativeElement.querySelector('.player-detail') as HTMLDialogElement;
      expect(dialog.textContent).toContain('BANQUILLO');
      expect(dialog.textContent).toContain('Sale por #6 Banquillo');
      expect(dialog.querySelectorAll('.movements li:not(.empty)')).toHaveLength(2);
      dialog.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.match-overlay')).not.toBeNull();
      rows[5]!.querySelector<HTMLButtonElement>('button')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      const next = fixture.nativeElement.querySelector('.player-detail') as HTMLDialogElement;
      expect(next.querySelector('h2')?.textContent).toContain('#6');
      expect(next.textContent).toContain('Entra por #1 Jugador 1');
      expect(next.textContent).not.toContain('Sale por #6 Banquillo');
      next.dispatchEvent(new Event('cancel', { cancelable: true }));
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.player-detail')).toBeNull();
      fixture.destroy();
    });

    it('also opens unused players from the compact tablet statistics', async () => {
      const { fixture } = await createPage();
      const buttons = fixture.nativeElement.querySelectorAll(
        '.compact-stats-table .player-detail-trigger',
      ) as NodeListOf<HTMLButtonElement>;
      buttons[5]!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      const dialog = fixture.nativeElement.querySelector('.player-detail') as HTMLDialogElement;
      expect(dialog.textContent).toContain('NO HA ENTRADO');
      expect(dialog.textContent).toContain('Sin tramos en pista.');
      expect(dialog.querySelector('.total-time dd')?.textContent).toBe('00:00');
      fixture.destroy();
    });
  });

  it('renders five court players and substitutes directly with the only bench player', async () => {
    const { fixture, notifications, store } = await createPage();
    await store.startClock();
    fixture.detectChanges();
    const clockEventCount = store
      .events()
      .filter((event) => event.type === 'CLOCK_STARTED' || event.type === 'CLOCK_STOPPED').length;
    const courtPlayers = fixture.nativeElement.querySelectorAll(
      '.court-player:not(.court-player--empty)',
    );
    expect(courtPlayers).toHaveLength(5);
    expect(
      [...courtPlayers].map((player) =>
        player.querySelector('.court-player-stint')?.textContent?.trim(),
      ),
    ).toEqual(['00:00', '00:00', '00:00', '00:00', '00:00']);
    const court = fixture.nativeElement.querySelector('.futsal-court') as HTMLElement;
    expect(court.getAttribute('aria-label')).toContain('Formación');
    expect(court.querySelector('.court-markings')).not.toBeNull();
    expect(
      [...court.querySelectorAll('.court-player')].map((player) =>
        player.getAttribute('data-slot'),
      ),
    ).toEqual(['1', '2', '3', '4', '5']);

    const makeSubstitution = vi.spyOn(store, 'makeSubstitution').mockResolvedValue(true);
    (courtPlayers[2] as HTMLButtonElement).click();
    fixture.detectChanges();

    const sheet = fixture.nativeElement.querySelector('.substitution-sheet') as HTMLElement;
    expect(sheet).toBeTruthy();
    expect(sheet.textContent).toContain('#3 Jugador 3');
    const benchOptions = sheet.querySelectorAll('.bench-option');
    expect(benchOptions).toHaveLength(1);
    expect(benchOptions[0]?.textContent).toContain('#6');
    expect(benchOptions[0]?.textContent).toContain('Banquillo');

    (benchOptions[0] as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(makeSubstitution).toHaveBeenCalledOnce();
    expect(makeSubstitution).toHaveBeenCalledWith('p3', 'p6');
    expect(store.clockRunning()).toBe(true);
    expect(
      store
        .events()
        .filter((event) => event.type === 'CLOCK_STARTED' || event.type === 'CLOCK_STOPPED'),
    ).toHaveLength(clockEventCount);
    expect(fixture.nativeElement.querySelector('.substitution-sheet')).toBeNull();
    expect(notifications.notification()?.message).toBe('Cambio realizado');
    expect(notifications.notification()?.action?.label).toBe('Deshacer');
    fixture.destroy();
  });

  it('renders the current effective stint and starts a paused substitution at 00:00', async () => {
    const currentMatch = activeMatch();
    currentMatch.clock = { ...currentMatch.clock, remainingMs: 1_055_000 };
    const events: MatchEvent[] = [
      ...lineupEvents(),
      {
        id: 'clock-started',
        matchId: currentMatch.id,
        type: 'CLOCK_STARTED',
        period: 1,
        gameClockMs: 1_200_000,
        timestamp: 6,
        sequence: 6,
        undone: false,
      },
      {
        id: 'clock-stopped',
        matchId: currentMatch.id,
        type: 'CLOCK_STOPPED',
        period: 1,
        gameClockMs: 1_055_000,
        timestamp: 7,
        sequence: 7,
        undone: false,
      },
      {
        id: 'paused-change',
        matchId: currentMatch.id,
        type: 'SUBSTITUTION',
        outPlayerId: 'p1',
        inPlayerId: 'p6',
        period: 1,
        gameClockMs: 1_055_000,
        timestamp: 8,
        sequence: 8,
        undone: false,
      },
    ];
    const { fixture } = await createPage(currentMatch, events);

    const court = fixture.nativeElement.querySelector('.futsal-court') as HTMLElement;
    const p6 = [...court.querySelectorAll('.court-player')].find((player) =>
      player.textContent?.includes('Banquillo'),
    ) as HTMLElement;
    expect(p6.querySelector('.court-player-stint')?.textContent).toContain('00:00');
    expect(
      [...court.querySelectorAll('.court-player-stint')].filter((timer) =>
        timer.textContent?.includes('02:25'),
      ),
    ).toHaveLength(4);
    expect(p6.getAttribute('aria-label')).toContain('Tiempo de tramo 00:00');
    fixture.destroy();
  });

  it('selects, edits and confirms the initial five before explicitly starting the match', async () => {
    const match = activeMatch();
    match.status = 'ready';
    match.startingLineupPlayerIds = [];
    const { committedEvents, fixture, store } = await createPage(match, []);

    const lineupButton = fixture.nativeElement.querySelector(
      '.court-lineup-config',
    ) as HTMLButtonElement;
    const clockButton = fixture.nativeElement.querySelector('.clock-fab') as HTMLButtonElement;
    expect(lineupButton.textContent).toContain('Seleccionar quinteto inicial');
    expect(fixture.nativeElement.querySelector('.match-clock').textContent).toContain('00:00');
    expect(clockButton.disabled).toBe(true);

    lineupButton.click();
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelectorAll(
      '.initial-lineup-option',
    ) as NodeListOf<HTMLButtonElement>;
    expect(options).toHaveLength(6);
    [...options].slice(0, 4).forEach((option) => option.click());
    fixture.detectChanges();
    expect(
      (fixture.nativeElement.querySelector('.confirm-initial-lineup') as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    options[4]?.click();
    fixture.detectChanges();
    expect(options[5]?.disabled).toBe(true);
    const confirm = fixture.nativeElement.querySelector(
      '.confirm-initial-lineup',
    ) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await vi.waitFor(() => expect(store.hasValidStartingLineup()).toBe(true));
    fixture.detectChanges();

    expect(store.match()?.status).toBe('ready');
    expect(store.clockRunning()).toBe(false);
    expect(committedEvents).toEqual([]);
    expect(fixture.nativeElement.querySelector('.court-lineup-config').textContent).toContain(
      'Editar quinteto inicial',
    );
    const enabledClockButton = fixture.nativeElement.querySelector(
      '.clock-fab',
    ) as HTMLButtonElement;
    expect(enabledClockButton.disabled).toBe(false);

    enabledClockButton.click();
    await vi.waitFor(() => expect(store.match()?.status).toBe('firstHalf'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.court-lineup-config')).toBeNull();
    expect(committedEvents.filter((event) => event.type === 'PLAYER_ENTERED')).toHaveLength(5);
    expect(committedEvents.some((event) => event.type === 'SUBSTITUTION')).toBe(false);
    fixture.destroy();
  });

  it('starts dismissing action feedback after its visible duration', async () => {
    const { fixture, notifications, store } = await createPage();
    vi.useFakeTimers();
    try {
      const registerGoalAgainst = vi.spyOn(store, 'registerGoalAgainst').mockResolvedValue(true);
      const goalAgainstButton = fixture.nativeElement.querySelectorAll(
        '.primary-actions .btn',
      )[1] as HTMLButtonElement;

      goalAgainstButton.click();
      await Promise.resolve();
      expect(registerGoalAgainst).toHaveBeenCalledOnce();
      const id = notifications.notification()?.id;
      expect(id).toBeDefined();
      notifications.animationDone(id!);
      expect(notifications.phase()).toBe('visible');

      await vi.advanceTimersByTimeAsync(2_599);
      expect(notifications.phase()).toBe('visible');

      await vi.advanceTimersByTimeAsync(1);
      expect(notifications.phase()).toBe('leaving');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('uses the same clock commands from the floating button', async () => {
    const { fixture, store } = await createPage();
    const startClock = vi.spyOn(store, 'startClock').mockResolvedValue();
    let fab = fixture.nativeElement.querySelector('.clock-fab') as HTMLButtonElement;
    expect(fab.getAttribute('aria-label')).toBe('Iniciar reloj');
    expect(fab.textContent).toContain('START');

    fab.click();
    expect(startClock).toHaveBeenCalledOnce();

    const match = store.match();
    expect(match).not.toBeNull();
    store.match.set({
      ...match!,
      clock: { ...match!.clock, running: true, startedAtEpochMs: Date.now() },
    });
    fixture.detectChanges();
    const stopClock = vi.spyOn(store, 'stopClock').mockResolvedValue();
    fab = fixture.nativeElement.querySelector('.clock-fab') as HTMLButtonElement;
    expect(fab.getAttribute('aria-label')).toBe('Pausar reloj');
    expect(fab.textContent).toContain('PAUSA');
    expect(fab.querySelectorAll('svg rect')).toHaveLength(2);

    fab.click();
    expect(stopClock).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('stops a running clock before opening the goal selector and keeps it stopped on cancel', async () => {
    const { fixture, store } = await createPage();
    await store.startClock();
    fixture.detectChanges();
    const stopClock = vi.spyOn(store, 'stopClock');

    (
      fixture.nativeElement.querySelector('.goal-actions .btn--primary') as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(stopClock).toHaveBeenCalledOnce();
    expect(store.clockRunning()).toBe(false);
    expect(store.events().filter((event) => event.type === 'CLOCK_STOPPED')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.goal-sheet')).not.toBeNull();
    expect(
      (fixture.nativeElement.querySelector('.live-match') as HTMLElement).classList.contains(
        'is-paused',
      ),
    ).toBe(true);

    (fixture.nativeElement.querySelector('.goal-sheet .sheet-cancel') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(store.clockRunning()).toBe(false);
    expect(store.events().filter((event) => event.type === 'CLOCK_STOPPED')).toHaveLength(1);
    expect(
      (fixture.nativeElement.querySelector('.live-match') as HTMLElement).classList.contains(
        'is-paused',
      ),
    ).toBe(true);
    fixture.destroy();
  });

  it('does not request another clock stop when an action starts with the clock stopped', async () => {
    const { fixture, store } = await createPage();
    const stopClock = vi.spyOn(store, 'stopClock');

    (
      fixture.nativeElement.querySelector('.goal-actions .btn--primary') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(stopClock).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.goal-sheet')).not.toBeNull();
    fixture.destroy();
  });

  it('stops the clock before registering a rival goal', async () => {
    const { fixture, store } = await createPage();
    await store.startClock();
    fixture.detectChanges();
    const stopClock = vi.spyOn(store, 'stopClock');
    const registerGoalAgainst = vi.spyOn(store, 'registerGoalAgainst').mockResolvedValue(true);

    (
      fixture.nativeElement.querySelector('.goal-actions .btn--danger') as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(stopClock).toHaveBeenCalledOnce();
    expect(registerGoalAgainst).toHaveBeenCalledOnce();
    expect(stopClock.mock.invocationCallOrder[0]).toBeLessThan(
      registerGoalAgainst.mock.invocationCallOrder[0]!,
    );
    expect(store.clockRunning()).toBe(false);
    fixture.destroy();
  });

  it('stops the clock for a home foul but keeps it running for a foul won', async () => {
    const { fixture, store } = await createPage();
    const stopClock = vi.spyOn(store, 'stopClock');
    const foulButtons = fixture.nativeElement.querySelectorAll(
      '.foul-actions button',
    ) as NodeListOf<HTMLButtonElement>;

    await store.startClock();
    fixture.detectChanges();
    foulButtons[0]?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.clockRunning()).toBe(false);
    expect(fixture.nativeElement.querySelector('.foul-sheet')).not.toBeNull();
    (fixture.nativeElement.querySelector('.foul-sheet .sheet-cancel') as HTMLButtonElement).click();

    await store.startClock();
    fixture.detectChanges();
    foulButtons[1]?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.clockRunning()).toBe(true);
    expect(fixture.nativeElement.querySelector('.foul-sheet')).not.toBeNull();
    expect(stopClock).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('keeps a running clock unchanged while opening and cancelling a substitution', async () => {
    const { fixture, store } = await createPage();
    await store.startClock();
    fixture.detectChanges();
    const stopClock = vi.spyOn(store, 'stopClock');

    (
      fixture.nativeElement.querySelector(
        '.court-player:not(.court-player--empty)',
      ) as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(stopClock).not.toHaveBeenCalled();
    expect(store.clockRunning()).toBe(true);
    expect(fixture.nativeElement.querySelector('.substitution-sheet')).not.toBeNull();
    (fixture.nativeElement.querySelector('.sheet-cancel') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(store.clockRunning()).toBe(true);
    expect(fixture.nativeElement.querySelector('.substitution-sheet')).toBeNull();
    fixture.destroy();
  });

  it('keeps the lineup header, command and court structure stable between clock states', async () => {
    const { fixture, store } = await createPage();
    await store.startClock();
    fixture.detectChanges();

    const panel = fixture.nativeElement.querySelector('.lineup-panel') as HTMLElement;
    const heading = panel.querySelector('.panel-heading') as HTMLElement;
    const runningIndicator = panel.querySelector('.live-indicator') as HTMLElement;
    const runningCommand = panel.querySelector('.period-command') as HTMLButtonElement;
    const court = panel.querySelector('.futsal-court') as HTMLElement;
    const playerSlots = [...court.querySelectorAll('.court-player')].map((player) =>
      player.getAttribute('data-slot'),
    );

    expect(panel.querySelector('#lineup-title')?.textContent).toContain('Quinteto en pista');
    expect(runningIndicator.textContent).toContain('En juego');
    expect(runningCommand.textContent).toContain('Reiniciar periodo');
    expect(runningCommand.disabled).toBe(true);

    await store.stopClock();
    fixture.detectChanges();

    expect(panel.querySelector('.panel-heading')).toBe(heading);
    expect(panel.querySelector('.live-indicator')?.textContent).toContain('Detenido');
    expect(panel.querySelector('.period-command')).toBe(runningCommand);
    expect(runningCommand.disabled).toBe(false);
    expect(panel.querySelector('.futsal-court')).toBe(court);
    expect(
      [...court.querySelectorAll('.court-player')].map((player) =>
        player.getAttribute('data-slot'),
      ),
    ).toEqual(playerSlots);
    fixture.destroy();
  });

  it('pulses only for an enabled stopped PLAY control', async () => {
    const { fixture, store } = await createPage();
    let fab = fixture.nativeElement.querySelector('.clock-fab') as HTMLButtonElement;
    expect(fab.classList.contains('clock-fab--pulse')).toBe(true);
    expect(fab.disabled).toBe(false);

    await store.startClock();
    fixture.detectChanges();
    fab = fixture.nativeElement.querySelector('.clock-fab') as HTMLButtonElement;
    expect(fab.classList.contains('clock-fab--pulse')).toBe(false);

    await store.stopClock();
    store.events.set(
      store
        .events()
        .filter((event) => event.type !== 'PLAYER_ENTERED')
        .slice(0, 2),
    );
    fixture.detectChanges();
    fab = fixture.nativeElement.querySelector('.clock-fab') as HTMLButtonElement;
    expect(store.canStartClock()).toBe(false);
    expect(fab.disabled).toBe(true);
    expect(fab.classList.contains('clock-fab--pulse')).toBe(false);
    fixture.destroy();
  });

  it('shows the paused shell only during a stopped playable period with time remaining', async () => {
    const { fixture, store } = await createPage();
    const shellIsPaused = () =>
      (fixture.nativeElement.querySelector('.live-match') as HTMLElement).classList.contains(
        'is-paused',
      );
    const setState = (status: Match['status'], running: boolean, remainingMs = 1_000_000) => {
      const match = store.match()!;
      store.match.set({
        ...match,
        status,
        clock: {
          ...match.clock,
          remainingMs,
          running,
          startedAtEpochMs: running ? Date.now() : null,
        },
      });
      fixture.detectChanges();
    };

    setState('ready', false);
    expect(shellIsPaused()).toBe(false);
    setState('firstHalf', true);
    expect(shellIsPaused()).toBe(false);
    setState('firstHalf', false);
    expect(shellIsPaused()).toBe(true);
    setState('secondHalf', false);
    expect(shellIsPaused()).toBe(true);
    setState('halftime', false);
    expect(shellIsPaused()).toBe(false);
    setState('finished', false);
    expect(shellIsPaused()).toBe(false);
    setState('firstHalf', false, 0);
    expect(shellIsPaused()).toBe(false);
    fixture.destroy();
  });

  it('confirms an early finish and leaves the loaded match in read-only consultation mode', async () => {
    const { fixture, store } = await createPage();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    (fixture.nativeElement.querySelectorAll('.match-nav button')[3] as HTMLButtonElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.finish-match') as HTMLButtonElement).click();
    fixture.detectChanges();

    const confirmation = fixture.nativeElement.querySelector('.confirm-dialog') as HTMLElement;
    expect(confirmation.textContent).toContain('¿Finalizar partido?');
    (confirmation.querySelector('.confirm-finish') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.match()?.status).toBe('finished');
    expect(store.clockRunning()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/matches', 'match-1']);
    expect(fixture.nativeElement.querySelector('.clock-fab')).toBeNull();
    expect(fixture.nativeElement.querySelector('.match-action')).toBeNull();
    expect(fixture.nativeElement.querySelector('.primary-actions')?.textContent).toContain(
      'Modo consulta',
    );
    expect(fixture.nativeElement.querySelector('.finished-duration')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.readonly-metadata')?.textContent).toContain(
      'Partido amistoso',
    );
    expect(fixture.nativeElement.querySelector('.readonly-metadata')?.textContent).toContain(
      '07/09/2026',
    );

    const consultationButtons = fixture.nativeElement.querySelectorAll(
      '.readonly-actions button',
    ) as NodeListOf<HTMLButtonElement>;
    consultationButtons[0]?.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.statistics-table')).not.toBeNull();
    fixture.destroy();
  });

  it('integrates the only visible clock and period into the scoreboard panel', async () => {
    const { fixture, store } = await createPage();
    const timers = fixture.nativeElement.querySelectorAll(
      '[role="timer"]',
    ) as NodeListOf<HTMLElement>;
    const matchState = fixture.nativeElement.querySelector('.match-state') as HTMLElement;

    expect(timers).toHaveLength(1);
    expect(matchState.contains(timers[0])).toBe(true);
    expect(timers[0]?.textContent).toBe(store.formattedClock());
    expect(matchState.textContent).toContain('1.ª parte');
    expect(matchState.textContent).toContain('Detenido');
    expect(matchState.textContent).toContain('INT');
    expect(matchState.textContent).toContain('RIV');
    expect(fixture.nativeElement.querySelector('.match-topbar [role="timer"]')).toBeNull();
    fixture.destroy();
  });

  it('opens the scorer selector with only current lineup players and registers one scorer', async () => {
    const { fixture, notifications, store } = await createPage();
    const registerGoalFor = vi.spyOn(store, 'registerGoalFor').mockResolvedValue(true);
    const goalButton = fixture.nativeElement.querySelector(
      '.goal-actions .btn--primary',
    ) as HTMLButtonElement;

    goalButton.click();
    fixture.detectChanges();
    const sheet = fixture.nativeElement.querySelector('.goal-sheet') as HTMLElement;
    const options = sheet.querySelectorAll('.goal-scorer-option') as NodeListOf<HTMLButtonElement>;
    expect(options).toHaveLength(5);
    expect(sheet.textContent).not.toContain('Banquillo');

    options[2]?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(registerGoalFor).toHaveBeenCalledOnce();
    expect(registerGoalFor).toHaveBeenCalledWith('p3');
    expect(fixture.nativeElement.querySelector('.goal-sheet')).toBeNull();
    expect(notifications.notification()?.message).toBe('Gol registrado');
    fixture.destroy();
  });

  it('shows seven quick actions including shot, save and bench discipline', async () => {
    const { fixture } = await createPage();
    const actions = fixture.nativeElement.querySelectorAll(
      '.primary-actions .btn',
    ) as NodeListOf<HTMLButtonElement>;

    expect(actions).toHaveLength(7);
    expect([...actions].map((button) => button.textContent?.trim().replace(/\s+/g, ' '))).toEqual([
      '+1 Gol',
      '+1 Gol rival',
      '! Falta',
      '! Falta a favor',
      'Disparo a favor',
      'Parada',
      '▰ Disciplina banquillo',
    ]);
    fixture.destroy();
  });

  it('registers a shot and save from the current lineup without stopping the clock', async () => {
    const { fixture, store, committedEvents } = await createPage();
    await store.startClock();
    fixture.detectChanges();
    const actions = fixture.nativeElement.querySelectorAll(
      '.foul-actions button',
    ) as NodeListOf<HTMLButtonElement>;
    actions[2]!.click();
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelectorAll(
      '.shot-save-sheet .bench-option',
    ) as NodeListOf<HTMLButtonElement>;
    expect(options).toHaveLength(5);
    options[0]!.click();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector(
        '.shot-save-sheet .disciplinary-options button',
      ) as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    expect(store.clockRunning()).toBe(true);
    expect(committedEvents.at(-1)).toMatchObject({
      type: 'SHOT',
      playerId: 'p1',
      outcome: 'on_target',
    });
    fixture.detectChanges();
    actions[3]!.click();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector('.shot-save-sheet .bench-option') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector('.shot-save-sheet .btn--primary') as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    expect(committedEvents.at(-1)).toMatchObject({ type: 'SAVE', playerId: 'p1' });
    expect(store.clockRunning()).toBe(true);
    fixture.destroy();
  });

  it('requires a player for both shot outcomes and cancels without an event', async () => {
    const { fixture, committedEvents } = await createPage();
    const openShot = () => {
      (
        fixture.nativeElement.querySelectorAll('.foul-actions button')[2] as HTMLButtonElement
      ).click();
      fixture.detectChanges();
    };
    const shotButtons = () =>
      [
        ...fixture.nativeElement.querySelectorAll('.shot-save-sheet .disciplinary-options button'),
      ] as HTMLButtonElement[];

    openShot();
    const options = fixture.nativeElement.querySelectorAll(
      '.shot-save-sheet .bench-option',
    ) as NodeListOf<HTMLButtonElement>;
    expect(options).toHaveLength(5);
    expect(shotButtons().map((button) => button.disabled)).toEqual([true, true]);
    options[1]!.click();
    fixture.detectChanges();
    expect(options[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(shotButtons().map((button) => button.disabled)).toEqual([false, false]);
    shotButtons()[1]!.click();
    await fixture.whenStable();
    expect(committedEvents.at(-1)).toMatchObject({
      type: 'SHOT',
      playerId: 'p2',
      outcome: 'off_target',
    });

    fixture.detectChanges();
    const count = committedEvents.length;
    openShot();
    (
      fixture.nativeElement.querySelector('.shot-save-sheet > .btn:last-child') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.shot-save-sheet')).toBeNull();
    expect(committedEvents).toHaveLength(count);
    fixture.destroy();
  });

  it('registers a goal without scorer from the same selector', async () => {
    const { fixture, store } = await createPage();
    const registerGoalFor = vi.spyOn(store, 'registerGoalFor').mockResolvedValue(true);
    (
      fixture.nativeElement.querySelector('.goal-actions .btn--primary') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('.goal-without-scorer') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(registerGoalFor).toHaveBeenCalledOnce();
    expect(registerGoalFor).toHaveBeenCalledWith(undefined);
    expect(fixture.nativeElement.querySelector('.goal-sheet')).toBeNull();
    fixture.destroy();
  });

  it('cancels scorer selection without registering a goal', async () => {
    const { fixture, store } = await createPage();
    const registerGoalFor = vi.spyOn(store, 'registerGoalFor').mockResolvedValue(true);
    (
      fixture.nativeElement.querySelector('.goal-actions .btn--primary') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('.goal-sheet .sheet-cancel') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(registerGoalFor).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.goal-sheet')).toBeNull();
    fixture.destroy();
  });

  it('opens statistics as an overlay and exports with the shared loading state', async () => {
    const { csvExporter, fixture, store } = await createPage();
    await store.startClock();
    expect(fixture.nativeElement.querySelector('.statistics-table')).toBeNull();
    (fixture.nativeElement.querySelectorAll('.match-nav button')[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector(
      '.match-overlay .export-csv',
    ) as HTMLButtonElement;

    expect(button).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.statistics-table')).not.toBeNull();
    const table = fixture.nativeElement.querySelector('.statistics-table') as HTMLElement;
    expect(table.textContent).toContain('Min total');
    expect(table.textContent).toContain('1.ª mitad');
    expect(table.textContent).toContain('2.ª mitad');
    const lineups = fixture.nativeElement.querySelector('.lineup-stat-list') as HTMLElement;
    expect(lineups.querySelectorAll('.lineup-stat')).toHaveLength(store.lineupStatistics().length);
    expect(lineups.textContent).toContain('1.ª mitad');
    expect(lineups.textContent).toContain('2.ª mitad');
    expect(lineups.textContent).toContain('Apariciones');
    expect(button.textContent).toContain('Exportar CSV');
    button.click();
    expect(csvExporter.export).toHaveBeenCalledOnce();
    expect(csvExporter.export).toHaveBeenCalledWith('match-1');

    csvExporter.isExporting.set(true);
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Exportando');
    fixture.destroy();
  });

  it('renders only total and first-half time in the compact statistics summary', async () => {
    const { fixture } = await createPage();
    const summary = fixture.nativeElement.querySelector('.tablet-statistics') as HTMLElement;
    const headers = [...summary.querySelectorAll('thead th')].map((header) =>
      header.textContent?.trim(),
    );

    expect(summary.textContent).toContain('Estadísticas');
    expect(summary.querySelectorAll('tbody tr')).toHaveLength(players.length);
    expect(headers).toEqual(['Jugador', 'Total', '1.ª parte']);
    expect(summary.querySelectorAll('tbody tr:first-child > *')).toHaveLength(3);
    expect(summary.textContent).toContain('#1');
    expect(summary.textContent).toContain('Jugador 1');

    (summary.querySelector('.panel-heading button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.match-overlay .statistics-table')).not.toBeNull();
    fixture.destroy();
  });

  it('switches the compact statistics summary to second-half time', async () => {
    const { fixture, store } = await createPage();
    store.match.update((match) =>
      match ? { ...match, status: 'secondHalf', currentPeriod: 2 } : match,
    );
    fixture.detectChanges();

    const summary = fixture.nativeElement.querySelector('.tablet-statistics') as HTMLElement;
    const headers = [...summary.querySelectorAll('thead th')].map((header) =>
      header.textContent?.trim(),
    );
    expect(headers).toEqual(['Jugador', 'Total', '2.ª parte']);
    expect(summary.textContent).not.toContain('1.ª parte');
    fixture.destroy();
  });

  it('opens events and secondary actions without changing the dashboard', async () => {
    const { fixture } = await createPage();
    const navigation = fixture.nativeElement.querySelectorAll(
      '.match-nav button',
    ) as NodeListOf<HTMLButtonElement>;

    navigation[1]?.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.match-overlay').textContent).toContain(
      'Timeline completo',
    );
    (fixture.nativeElement.querySelector('.overlay-close') as HTMLButtonElement).click();
    fixture.detectChanges();

    navigation[3]?.click();
    fixture.detectChanges();
    const moreOverlay = fixture.nativeElement.querySelector('.match-overlay') as HTMLElement;
    expect(moreOverlay.textContent).toContain('Exportar CSV');
    expect(moreOverlay.textContent).toContain('Abandonar partido');
    expect(fixture.nativeElement.querySelector('.match-dashboard')).not.toBeNull();
    fixture.destroy();
  });

  it('registers a direct red from the foul sheet and shows numerical inferiority', async () => {
    const { fixture, store } = await createPage();
    const ownFoul = fixture.nativeElement.querySelector(
      '.foul-actions button',
    ) as HTMLButtonElement;
    ownFoul.click();
    fixture.detectChanges();

    const playerOptions = fixture.nativeElement.querySelectorAll(
      '.foul-player-options .bench-option',
    ) as NodeListOf<HTMLButtonElement>;
    expect(playerOptions).toHaveLength(5);
    playerOptions[2]?.click();
    fixture.detectChanges();
    const sanctions = fixture.nativeElement.querySelectorAll(
      '.disciplinary-options button',
    ) as NodeListOf<HTMLButtonElement>;
    sanctions[3]?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.currentLineup()).toHaveLength(4);
    expect(store.sentOffPlayers().map((player) => player.id)).toEqual(['p3']);
    expect(store.benchPlayers().map((player) => player.id)).toEqual(['p6']);
    const reductionSlot = fixture.nativeElement.querySelector(
      '.court-player--reduction',
    ) as HTMLElement;
    expect(reductionSlot.textContent).toContain('02:00');
    expect(reductionSlot.getAttribute('data-slot')).toBe('5');
    expect((reductionSlot.closest('.futsal-court') as HTMLElement).contains(reductionSlot)).toBe(
      true,
    );
    expect(fixture.nativeElement.querySelector('.foul-sheet')).toBeNull();
    fixture.destroy();
  });

  it.each(['directRed', 'secondYellow'] as const)(
    'offers a replacement immediately after conceding following a %s',
    async (action) => {
      const { fixture, store } = await createPage();
      if (action === 'secondYellow') await store.registerTeamFoul('p3', 'yellow');
      expect(await store.registerTeamFoul('p3', action)).toBe(true);
      await store.startClock();
      fixture.detectChanges();

      (
        fixture.nativeElement.querySelector('.goal-actions .btn--danger') as HTMLButtonElement
      ).click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(store.clockRunning()).toBe(false);
      expect(store.score()).toEqual({ home: 0, away: 1 });
      expect(store.ourReductions()[0]).toMatchObject({
        status: 'replacementAllowed',
        releasedReason: 'opponentGoal',
        remainingMs: 0,
      });
      const sheet = fixture.nativeElement.querySelector('.substitution-sheet') as HTMLElement;
      expect(sheet?.querySelector('h2')?.textContent).toBe('Reponer jugador');
      const options = sheet.querySelectorAll<HTMLButtonElement>('.bench-option');
      expect(options).toHaveLength(1);
      expect(options[0]?.textContent).toContain('#6');
      options[0]!.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(store.lineupPlayerIds()).toEqual(['p1', 'p2', 'p4', 'p5', 'p6']);
      expect(store.ourReductions()).toEqual([]);
      expect(store.sentOffPlayers().map((player) => player.id)).toEqual(['p3']);
      expect(fixture.nativeElement.querySelector('.substitution-sheet')).toBeNull();
      await store.load('match-1');
      expect(store.lineupPlayerIds()).toEqual(['p1', 'p2', 'p4', 'p5', 'p6']);
      expect(store.ourReductions()).toEqual([]);
      fixture.destroy();
    },
  );

  it('does not offer a replacement after conceding with both teams at four players', async () => {
    const { fixture, store } = await createPage();
    await store.registerTeamFoul('p3', 'directRed');
    await store.registerOpponentFoul('directRed', 7);
    fixture.detectChanges();

    (
      fixture.nativeElement.querySelector('.goal-actions .btn--danger') as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.score()).toEqual({ home: 0, away: 1 });
    expect(store.ourReductions()[0]?.status).toBe('active');
    expect(fixture.nativeElement.querySelector('.substitution-sheet')).toBeNull();
    fixture.destroy();
  });

  it('adds and reuses a rival jersey number for a second yellow', async () => {
    const { fixture, store } = await createPage();
    const openOpponentFoul = () =>
      (
        fixture.nativeElement.querySelectorAll('.foul-actions button')[1] as HTMLButtonElement
      ).click();

    openOpponentFoul();
    fixture.detectChanges();
    let sanctions = fixture.nativeElement.querySelectorAll(
      '.disciplinary-options button',
    ) as NodeListOf<HTMLButtonElement>;
    sanctions[1]?.click();
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector(
      '.opponent-number-field input',
    ) as HTMLInputElement;
    input.value = '7';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.register-opponent-card') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.knownOpponentPlayers()).toEqual([7]);
    expect(store.disciplinaryState().opponentPlayers[0]).toMatchObject({ yellowCards: 1 });

    openOpponentFoul();
    fixture.detectChanges();
    sanctions = fixture.nativeElement.querySelectorAll(
      '.disciplinary-options button',
    ) as NodeListOf<HTMLButtonElement>;
    sanctions[2]?.click();
    fixture.detectChanges();
    const known = fixture.nativeElement.querySelector(
      '.opponent-number-option',
    ) as HTMLButtonElement;
    expect(known.textContent).toContain('#7');
    expect(known.textContent).toContain('🟨');
    expect(known.disabled).toBe(false);
    known.click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.register-opponent-card') as HTMLButtonElement).click();
    await fixture.whenStable();

    expect(store.disciplinaryState().opponentPlayers[0]).toMatchObject({
      yellowCards: 2,
      secondYellowSendOffs: 1,
      sentOff: true,
    });
    expect(store.opponentSecondYellowSendOffsByNumber(7)).toBe(1);
    expect(store.opponentDirectRedsByNumber(7)).toBe(0);
    expect(store.isOpponentPlayerSentOff(7)).toBe(true);
    expect(store.opponentReductions()).toHaveLength(1);
    fixture.destroy();
  });

  it('renders detailed discipline for players, rival numbers and unattributed fouls', async () => {
    const { fixture, store } = await createPage();
    store.events.set([
      ...store.events(),
      foulEvent('p1-foul', 6, 'home', { playerId: 'p1' }),
      foulEvent('p1-yellow', 7, 'home', { playerId: 'p1', action: 'yellow' }),
      foulEvent('p2-yellow', 8, 'home', { playerId: 'p2', action: 'yellow' }),
      foulEvent('p2-second', 9, 'home', { playerId: 'p2', action: 'secondYellow' }),
      foulEvent('p3-red', 10, 'home', { playerId: 'p3', action: 'directRed' }),
      foulEvent('rival-seven', 11, 'away', { opponentPlayerNumber: 7, action: 'yellow' }),
      foulEvent('rival-unknown-1', 12, 'away'),
      foulEvent('rival-unknown-2', 13, 'away'),
    ]);
    fixture.detectChanges();

    const navButtons = fixture.nativeElement.querySelectorAll(
      '.match-nav button',
    ) as NodeListOf<HTMLButtonElement>;
    navButtons[2]?.click();
    fixture.detectChanges();

    const panel = fixture.nativeElement.querySelector('.discipline-panel') as HTMLElement;
    expect(panel.querySelectorAll('.discipline-summary-card')).toHaveLength(2);
    expect(panel.textContent).toContain('Jugador 1');
    expect(panel.textContent).toContain('2 faltas');
    expect(panel.textContent).toContain('Amarilla');
    expect(panel.textContent).toContain('Segunda amarilla · Expulsado');
    expect(panel.textContent).toContain('Roja directa · Expulsado');
    expect(panel.textContent).toContain('#7');
    expect(panel.textContent).toContain('Faltas sin jugador identificado: 2');
    expect(panel.querySelectorAll('.sanction-card')).toHaveLength(2);
    fixture.destroy();
  });

  it('shows a useful discipline empty state', async () => {
    const { fixture } = await createPage();
    const navButtons = fixture.nativeElement.querySelectorAll(
      '.match-nav button',
    ) as NodeListOf<HTMLButtonElement>;
    navButtons[2]?.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.discipline-empty')).toHaveLength(5);
    expect(fixture.nativeElement.querySelector('.discipline-panel').textContent).toContain(
      'Sin faltas ni tarjetas registradas.',
    );
    fixture.destroy();
  });

  it('preserves the clock and registers a staff protest from the bench discipline sheet', async () => {
    const { fixture, notifications, store } = await createPage();
    await store.startClock();
    fixture.detectChanges();
    const stopClock = vi.spyOn(store, 'stopClock');
    const register = vi.spyOn(store, 'registerBenchDiscipline').mockResolvedValue(true);

    (fixture.nativeElement.querySelector('.bench-discipline-action') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    const sheet = fixture.nativeElement.querySelector('.bench-discipline-sheet') as HTMLElement;
    expect(stopClock).not.toHaveBeenCalled();
    expect(store.clockRunning()).toBe(true);
    expect(sheet).not.toBeNull();
    const memberButtons = sheet
      .querySelectorAll('.bench-discipline-toggle')[1]
      ?.querySelectorAll('button') as NodeListOf<HTMLButtonElement>;
    memberButtons[1]?.click();
    fixture.detectChanges();
    expect(sheet.textContent).toContain('Entrenador');
    expect(sheet.textContent).toContain('NO SUMA FALTA');

    (
      sheet.querySelector('.bench-discipline-confirmation .btn--primary') as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(register).toHaveBeenCalledWith(
      'home',
      { subjectKind: 'staff', staffRole: 'headCoach', staffName: undefined },
      'yellow',
      'protest',
    );
    expect(fixture.nativeElement.querySelector('.bench-discipline-sheet')).toBeNull();
    expect(notifications.notification()?.message).toBe('Disciplina de banquillo registrada');
    fixture.destroy();
  });

  it('counts an on-court protest caution while keeping an indirect infringement non-accumulated', async () => {
    const { fixture, store } = await createPage();
    const openHomeFoul = () =>
      (
        fixture.nativeElement.querySelectorAll('.foul-actions button')[0] as HTMLButtonElement
      ).click();

    openHomeFoul();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelectorAll('.record-mode-options button')[1] as HTMLButtonElement
    ).click();
    (
      fixture.nativeElement.querySelector('.foul-player-options button') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const sanctionGroups = fixture.nativeElement.querySelectorAll(
      '.foul-sheet .disciplinary-options',
    ) as NodeListOf<HTMLElement>;
    (
      sanctionGroups[sanctionGroups.length - 1]!.querySelector('button') as HTMLButtonElement
    ).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.currentPeriodFouls().home).toBe(1);
    expect(store.disciplinaryState().teams.home.yellowCards).toBe(1);
    expect(store.events().some((event) => event.type === 'DISCIPLINE')).toBe(true);

    openHomeFoul();
    fixture.detectChanges();
    const accumulated = fixture.nativeElement.querySelector(
      '.accumulated-foul-field input',
    ) as HTMLInputElement;
    accumulated.checked = false;
    accumulated.dispatchEvent(new Event('change'));
    (
      fixture.nativeElement.querySelector('.foul-player-options button') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector(
        '.foul-sheet .disciplinary-options button',
      ) as HTMLButtonElement
    ).click();
    await fixture.whenStable();

    expect(store.currentPeriodFouls().home).toBe(1);
    expect(store.events().at(-1)).toMatchObject({
      type: 'FOUL',
      countsAsAccumulatedFoul: false,
      restart: 'indirect-free-kick',
    });
    fixture.destroy();
  });

  it('corrects an earlier foul from Discipline and retains its card and later actions after reload', async () => {
    const earlier = foulEvent('earlier', 6, 'home', { playerId: 'p1', action: 'yellow' });
    const later = foulEvent('later', 7, 'away', { opponentPlayerNumber: 12 });
    const { fixture, store } = await createPage(activeMatch(), [...lineupEvents(), earlier, later]);
    await store.startClock();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.match-nav button')[2] as HTMLButtonElement).click();
    fixture.detectChanges();
    const history = fixture.nativeElement
      .querySelector('#discipline-fouls-title')
      .closest('section') as HTMLElement;
    (history.querySelectorAll('button')[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    const editor = fixture.nativeElement.querySelector(
      '[aria-labelledby="edit-foul-title"]',
    ) as HTMLElement;
    const select = editor.querySelector('select')!;
    select.value = 'p2';
    select.dispatchEvent(new Event('change'));
    const checkbox = editor.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox.click();
    fixture.detectChanges();
    (editor.querySelector('.btn--primary') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-labelledby="edit-foul-title"]')).toBeNull();
    await store.load('match-1');
    expect(store.clockRunning()).toBe(true);
    expect(store.currentPeriodFouls()).toEqual({ home: 0, away: 1 });
    expect(store.disciplinaryState().players['p1']).toMatchObject({ fouls: 0, yellowCards: 1 });
    expect(store.disciplinaryState().players['p2']).toMatchObject({
      fouls: 1,
      nonAccumulatedInfringements: 1,
      yellowCards: 0,
    });
    expect(store.events().find(({ id }) => id === 'later')).toEqual(later);
    expect(store.events().find(({ id }) => id === 'earlier')).toMatchObject({
      gameClockMs: earlier.gameClockMs,
      sequence: 6,
      foulPlayerId: 'p2',
      playerId: 'p1',
    });
    fixture.destroy();
  });

  it.each(['home', 'away'] as const)(
    'removes an earlier %s foul while preserving its card and later actions',
    async (team) => {
      const earlier = foulEvent('earlier', 6, team, {
        playerId: team === 'home' ? 'p1' : undefined,
        opponentPlayerNumber: team === 'away' ? 12 : undefined,
        action: 'yellow',
      });
      const later = foulEvent('later', 7, 'home', { playerId: 'p3' });
      const { fixture, store } = await createPage(activeMatch(), [
        ...lineupEvents(),
        earlier,
        later,
      ]);
      expect(await store.editDiscipline({ eventId: 'earlier', action: 'removeFoul' })).toBe(true);
      await store.load('match-1');
      expect(store.disciplinaryState().teams[team].yellowCards).toBe(1);
      expect(store.currentPeriodFouls()).toEqual({ home: 1, away: 0 });
      expect(store.events().find(({ id }) => id === 'earlier')).toMatchObject({
        type: 'DISCIPLINE',
        disciplinaryAction: 'yellow',
        sequence: 6,
      });
      expect(store.events().find(({ id }) => id === 'later')).toEqual(later);
      fixture.destroy();
    },
  );

  it('corrects an unattributed rival foul and can clear its number again', async () => {
    const source = foulEvent('unknown', 6, 'away');
    const { fixture, store } = await createPage(activeMatch(), [...lineupEvents(), source]);
    expect(
      await store.editDiscipline({
        eventId: source.id,
        action: 'editFoul',
        opponentPlayerNumber: 0,
        accumulated: true,
      }),
    ).toBe(false);
    expect(
      await store.editDiscipline({
        eventId: source.id,
        action: 'editFoul',
        opponentPlayerNumber: 12,
        accumulated: true,
      }),
    ).toBe(true);
    expect(store.disciplinaryState().opponentPlayers[0]).toMatchObject({
      jerseyNumber: 12,
      fouls: 1,
    });
    expect(
      await store.editDiscipline({ eventId: source.id, action: 'editFoul', accumulated: true }),
    ).toBe(true);
    await store.load('match-1');
    expect(store.disciplineView().away.unattributedFouls).toBe(1);
    expect(await store.editDiscipline({ eventId: source.id, action: 'removeFoul' })).toBe(true);
    expect(store.currentPeriodFouls().away).toBe(0);
    expect(store.lastUndoableEvent()?.id).not.toBe(source.id);
    fixture.destroy();
  });

  it('removes a standalone yellow through its editor after a later action', async () => {
    const { fixture, store } = await createPage();
    expect(await store.registerStandaloneDiscipline('home', 'yellow', 'protest', 'p1')).toBe(true);
    await store.registerOpponentFoul();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.match-nav button')[2] as HTMLButtonElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.edit-yellow-card') as HTMLButtonElement).click();
    fixture.detectChanges();
    const editor = fixture.nativeElement.querySelector(
      '[aria-labelledby="edit-yellow-card-title"]',
    ) as HTMLElement;
    const remove = [...editor.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Retirar solo'),
    )!;
    remove.click();
    await fixture.whenStable();
    await store.load('match-1');
    expect(store.disciplinaryState().teams.home.yellowCards).toBe(0);
    expect(store.currentPeriodFouls().away).toBe(1);
    fixture.destroy();
  });

  it('retires an embedded yellow without removing the corrected foul', async () => {
    const earlier = foulEvent('earlier', 6, 'home', { playerId: 'p1', action: 'yellow' });
    const { fixture, store } = await createPage(activeMatch(), [...lineupEvents(), earlier]);
    expect(
      await store.editDiscipline({
        eventId: 'earlier',
        action: 'editFoul',
        playerId: 'p2',
        accumulated: true,
      }),
    ).toBe(true);
    expect(await store.editDiscipline({ eventId: 'earlier', action: 'removeYellow' })).toBe(true);
    await store.load('match-1');
    expect(store.currentPeriodFouls().home).toBe(1);
    expect(store.disciplinaryState().teams.home.yellowCards).toBe(0);
    expect(store.disciplinaryState().players['p2'].fouls).toBe(1);
    fixture.destroy();
  });

  it('rejects invalid corrections, undone events, finished matches and removal before a second yellow', async () => {
    const earlier = foulEvent('earlier', 6, 'home', { playerId: 'p1', action: 'yellow' });
    const second = foulEvent('second', 7, 'home', { playerId: 'p1', action: 'secondYellow' });
    const { fixture, store } = await createPage(activeMatch(), [
      ...lineupEvents(),
      earlier,
      second,
      { ...foulEvent('undone', 8, 'away'), undone: true },
    ]);
    expect(await store.editDiscipline({ eventId: 'earlier', action: 'removeYellow' })).toBe(false);
    expect(store.error()).toContain('segunda amarilla');
    expect(
      await store.editDiscipline({
        eventId: 'earlier',
        action: 'editFoul',
        playerId: 'missing',
        accumulated: true,
      }),
    ).toBe(false);
    expect(await store.editDiscipline({ eventId: 'undone', action: 'removeFoul' })).toBe(false);
    await store.finishMatch();
    expect(await store.editDiscipline({ eventId: 'earlier', action: 'removeFoul' })).toBe(false);
    expect(store.events().find(({ id }) => id === 'earlier')).toEqual(earlier);
    fixture.destroy();
  });

  it('edits a related yellow card from Discipline without moving the foul or stopping the clock', async () => {
    const relatedYellow = foulEvent('related-yellow', 6, 'home', {
      playerId: 'p1',
      action: 'yellow',
    });
    const { fixture, store } = await createPage(activeMatch(), [...lineupEvents(), relatedYellow]);
    await store.startClock();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.match-nav button')[2] as HTMLButtonElement).click();
    fixture.detectChanges();

    const row = [
      ...fixture.nativeElement
        .querySelectorAll('.discipline-side')[0]
        .querySelectorAll('.discipline-player-row'),
    ].find((candidate) => candidate.textContent?.includes('Jugador 1')) as HTMLElement;
    expect(row.textContent).toContain('#1');
    expect(row.textContent).toContain('Tarjeta amarilla');
    expect(row.textContent).toContain('Editar');
    (row.querySelector('.edit-yellow-card') as HTMLButtonElement).click();
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelectorAll(
      '.edit-yellow-card-options .bench-option',
    ) as NodeListOf<HTMLButtonElement>;
    options[1]?.click();
    fixture.detectChanges();
    const editor = fixture.nativeElement.querySelector('.edit-yellow-card-sheet') as HTMLElement;
    expect(editor.textContent).toContain('Se cambiará solo la tarjeta');
    (editor.querySelector('.edit-yellow-card-actions .btn--primary') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.clockRunning()).toBe(true);
    expect(store.currentPeriodFouls().home).toBe(1);
    expect(store.disciplinaryState().players['p1']).toMatchObject({ fouls: 1, yellowCards: 0 });
    expect(store.disciplinaryState().players['p2']).toMatchObject({ fouls: 0, yellowCards: 1 });
    expect(store.disciplinaryState().teams.home.yellowCards).toBe(1);
    expect(store.events().find(({ id }) => id === relatedYellow.id)).toMatchObject({
      id: relatedYellow.id,
      playerId: 'p2',
      foulPlayerId: 'p1',
      gameClockMs: relatedYellow.gameClockMs,
      period: relatedYellow.period,
    });
    expect(store.timeline().find(({ eventId }) => eventId === relatedYellow.id)?.label).toContain(
      'Jugador 2',
    );
    fixture.destroy();
  });

  it('edits a rival yellow dorsal from its Discipline row without moving the foul', async () => {
    const rivalYellow = foulEvent('rival-yellow', 6, 'away', {
      opponentPlayerNumber: 12,
      action: 'yellow',
    });
    const { fixture, store } = await createPage(activeMatch(), [...lineupEvents(), rivalYellow]);
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.match-nav button')[2] as HTMLButtonElement).click();
    fixture.detectChanges();

    const rivalSide = fixture.nativeElement
      .querySelector('#away-discipline-title')
      .closest('.discipline-side') as HTMLElement;
    const row = [...rivalSide.querySelectorAll('.discipline-player-row')].find((candidate) =>
      candidate.textContent?.includes('#12'),
    ) as HTMLElement;
    expect(row.textContent).toContain('Tarjeta amarilla rival');
    (row.querySelector('.edit-yellow-card') as HTMLButtonElement).click();
    fixture.detectChanges();

    const editor = fixture.nativeElement.querySelector('.edit-yellow-card-sheet') as HTMLElement;
    const input = editor.querySelector(
      '.edit-opponent-yellow-card-number input',
    ) as HTMLInputElement;
    input.value = '7';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(editor.textContent).toContain('Se cambiará solo la tarjeta');
    (editor.querySelector('.edit-yellow-card-actions .btn--primary') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.currentPeriodFouls().away).toBe(1);
    expect(store.disciplinaryState().opponentPlayers).toEqual([
      expect.objectContaining({ jerseyNumber: 7, fouls: 0, yellowCards: 1 }),
      expect.objectContaining({ jerseyNumber: 12, fouls: 1, yellowCards: 0 }),
    ]);
    expect(store.events().find(({ id }) => id === rivalYellow.id)).toMatchObject({
      id: rivalYellow.id,
      opponentPlayerNumber: 7,
      foulOpponentPlayerNumber: 12,
      gameClockMs: rivalYellow.gameClockMs,
      period: rivalYellow.period,
    });
    expect(store.timeline().find(({ eventId }) => eventId === rivalYellow.id)?.label).toContain(
      'rival #7',
    );
    fixture.destroy();
  });
});
