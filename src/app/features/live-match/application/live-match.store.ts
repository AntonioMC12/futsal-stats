import { shouldAutoStopClock } from '../domain/event-clock-policy';
import { EditDisciplineInput, EditDisciplineUseCase } from './edit-discipline.use-case';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import {
  DEFAULT_PERIOD_DURATION_MS,
  formatGameClock,
  projectRemaining,
} from '../../../core/clock/match-clock';
import {
  MATCH_EVENT_REPOSITORY,
  MATCH_REPOSITORY,
  PLAYER_REPOSITORY,
} from '../../../core/persistence/persistence.tokens';
import { createId } from '../../../core/utils/id';
import { DomainResult } from '../../../core/utils/result';
import { Match } from '../../../shared/models/match';
import {
  BenchDisciplineAction,
  BenchDisciplineReason,
  DisciplineReason,
  DisciplinaryAction,
  FoulTeam,
  MatchEvent,
} from '../../../shared/models/match-event';
import { Player } from '../../../shared/models/player';
import { deriveMatchState } from '../domain/derived-match-state';
import { deriveDisciplinaryState, registerRedCardReplacement } from '../domain/discipline';
import { createDisciplineView } from '../domain/discipline-view';
import { registerFoul as createFoul } from '../domain/foul';
import { registerShot as createShot, registerSave as createSave } from '../domain/shot-save';
import { registerDisciplinarySanction as createDisciplinarySanction } from '../domain/disciplinary-sanction';
import { GoalSide, registerGoal as createGoal } from '../domain/goal';
import {
  finishPeriod,
  finishMatch,
  freezeFinishedClock,
  resetMatchClock,
  startMatchClock,
  startNextPeriod,
  stopMatchClock,
  synchronizeExpiredClock,
} from '../domain/match-lifecycle';
import { createEventsForTransition, MatchClockCommand } from '../domain/match-transition-events';
import { createMatchStatisticsProjection, MatchStatistics } from '../domain/match-statistics';
import { createMatchTimeline } from '../domain/match-timeline';
import { currentOnCourtStintDuration, PlayerPlayingTimes } from '../domain/player-playing-time';
import { makeSubstitution as createSubstitution } from '../domain/substitution';
import { findLastUndoableEvent, undoLastEvent as createUndoLastEvent } from '../domain/undo';
import { configureStartingLineup, hasValidStartingLineup } from '../domain/starting-lineup';
import { DeleteMatchService } from '../../matches/application/delete-match.service';
import {
  BenchDisciplineSubject,
  createStaffIdentityKey,
  registerBenchDiscipline as createBenchDiscipline,
} from '../domain/bench-discipline';
import {
  DisciplineUpdateError,
  EditYellowCardUseCase,
  InvalidDisciplinaryPlayerError,
  MatchReadonlyError,
  PlayerNotInMatchError,
  YellowCardNotFoundError,
} from './edit-yellow-card.use-case';

@Injectable()
export class LiveMatchStore {
  private readonly matches = inject(MATCH_REPOSITORY);
  private readonly eventStore = inject(MATCH_EVENT_REPOSITORY);
  private readonly playerRepository = inject(PLAYER_REPOSITORY);
  private readonly deleteMatchService = inject(DeleteMatchService);
  private readonly editYellowCardUseCase = inject(EditYellowCardUseCase);
  private readonly editDisciplineUseCase = inject(EditDisciplineUseCase);
  private readonly destroyRef = inject(DestroyRef);
  private readonly now = signal(Date.now());
  private commandInProgress = false;
  private clockWrites: Promise<boolean> | null = null;
  readonly clockSaving = signal(false);
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly match = signal<Match | null>(null);
  readonly events = signal<MatchEvent[]>([]);
  readonly players = signal<Player[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly deleting = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly remainingMs = computed(() => {
    const match = this.match();
    return match ? projectRemaining(match.clock, this.now()) : DEFAULT_PERIOD_DURATION_MS;
  });
  readonly formattedClock = computed(() =>
    this.match()?.status === 'ready' ? '00:00' : formatGameClock(this.remainingMs()),
  );
  readonly clockRunning = computed(() => this.match()?.clock.running ?? false);
  readonly periodLabel = computed(() => labelFor(this.match()));
  readonly derivedState = computed(() => {
    const match = this.match();
    return match ? deriveMatchState(match, this.events()) : null;
  });
  readonly disciplinaryState = computed(() => {
    const state = this.derivedState();
    if (!state) return deriveDisciplinaryState([], 0);
    const currentSegment =
      state.clockRunning && state.runningSegmentStartedAtGameClockMs !== null
        ? Math.max(0, state.runningSegmentStartedAtGameClockMs - this.remainingMs())
        : 0;
    return deriveDisciplinaryState(this.events(), state.completedElapsedMs + currentSegment);
  });
  readonly disciplineView = computed(() =>
    createDisciplineView(
      this.disciplinaryState(),
      this.players(),
      this.events(),
      this.match()?.currentPeriod ?? 1,
    ),
  );
  readonly timeline = computed(() =>
    createMatchTimeline(
      this.events(),
      Object.fromEntries(this.players().map((player) => [player.id, player.name])),
      Object.fromEntries(this.players().map((player) => [player.id, player.number])),
    ),
  );
  readonly lastUndoableEvent = computed(() => findLastUndoableEvent(this.events()));
  readonly canUndo = computed(
    () =>
      this.match()?.status !== 'finished' && this.lastUndoableEvent() !== null && !this.saving(),
  );
  readonly lineupPlayerIds = computed(() => {
    const match = this.match();
    if (!match) {
      return [];
    }
    return match.status === 'ready'
      ? match.startingLineupPlayerIds
      : (this.derivedState()?.currentLineupPlayerIds ?? []);
  });
  readonly currentLineup = computed(() => {
    const playersById = new Map(this.players().map((player) => [player.id, player]));
    return this.lineupPlayerIds().flatMap((playerId) => {
      const player = playersById.get(playerId);
      return player ? [player] : [];
    });
  });
  readonly benchPlayers = computed(() => {
    const lineupIds = new Set(this.lineupPlayerIds());
    const sentOffIds = new Set(this.disciplinaryState().sentOffPlayerIds);
    return this.players().filter(
      (player) => !lineupIds.has(player.id) && !sentOffIds.has(player.id),
    );
  });
  readonly sentOffPlayers = computed(() => {
    const sentOffIds = new Set(this.disciplinaryState().sentOffPlayerIds);
    return this.players().filter((player) => sentOffIds.has(player.id));
  });
  readonly ourReductions = computed(() =>
    this.disciplinaryState().reductions.filter(
      (reduction) => reduction.team === 'home' && reduction.status !== 'replacementCompleted',
    ),
  );
  readonly opponentReductions = computed(() =>
    this.disciplinaryState().reductions.filter(
      (reduction) => reduction.team === 'away' && reduction.status !== 'replacementCompleted',
    ),
  );
  readonly knownOpponentPlayers = computed(() =>
    this.disciplinaryState().opponentPlayers.map((player) => player.jerseyNumber),
  );
  private readonly statisticsProjection = computed(() => {
    const match = this.match();
    return match ? createMatchStatisticsProjection(match, this.events()) : null;
  });
  readonly statistics = computed<MatchStatistics>(
    () =>
      this.statisticsProjection()?.(this.remainingMs()) ?? {
        players: {},
        lineups: [],
        playerStints: {},
      },
  );
  readonly playerPlayingTimes = computed<PlayerPlayingTimes>(() => this.statistics().players);
  readonly lineupStatistics = computed(() => this.statistics().lineups);
  readonly currentStintDurations = computed<Readonly<Record<string, number>>>(() => {
    const period = this.match()?.currentPeriod ?? 1;
    const stints = this.statistics().playerStints;
    return Object.fromEntries(
      this.lineupPlayerIds().map((playerId) => [
        playerId,
        currentOnCourtStintDuration(stints[playerId], period),
      ]),
    );
  });
  readonly canSubstitute = computed(() => {
    const status = this.match()?.status;
    return status === 'firstHalf' || status === 'halftime' || status === 'secondHalf';
  });
  readonly score = computed(() => this.derivedState()?.score ?? { home: 0, away: 0 });
  readonly canRegisterGoal = computed(() => {
    const status = this.match()?.status;
    return (
      (status === 'firstHalf' || status === 'secondHalf') &&
      this.lineupPlayerIds().length >= 3 &&
      this.lineupPlayerIds().length <= 5
    );
  });
  readonly currentPeriodFouls = computed(() => {
    const period = this.match()?.currentPeriod ?? 1;
    return this.derivedState()?.foulsByPeriod[period] ?? { home: 0, away: 0 };
  });
  readonly foulsByPeriod = computed(() => {
    const match = this.match();
    if (!match) {
      return [];
    }
    const derived = this.derivedState()?.foulsByPeriod ?? {};
    return Array.from({ length: match.periodCount }, (_, index) => {
      const period = index + 1;
      const fouls = derived[period] ?? { home: 0, away: 0 };
      return { period, ...fouls };
    });
  });
  readonly canRegisterFoul = computed(() => {
    const status = this.match()?.status;
    return status === 'firstHalf' || status === 'secondHalf';
  });
  readonly canRegisterBenchDiscipline = this.canRegisterFoul;
  readonly hasValidStartingLineup = computed(() => {
    const match = this.match();
    return match ? hasValidStartingLineup(match) : false;
  });
  readonly canStartClock = computed(() => {
    const match = this.match();
    if (!match) return false;
    if (match.status === 'ready') return this.hasValidStartingLineup();
    return (
      this.lineupPlayerIds().length >= 3 && this.disciplinaryState().onCourtPlayerCounts.away >= 3
    );
  });
  readonly matchElapsedMs = computed(() => {
    const state = this.derivedState();
    if (!state) {
      return 0;
    }
    const currentSegment =
      state.clockRunning && state.runningSegmentStartedAtGameClockMs !== null
        ? Math.max(0, state.runningSegmentStartedAtGameClockMs - this.remainingMs())
        : 0;
    return state.completedElapsedMs + currentSegment;
  });

  opponentYellowCardsByNumber(number: number): number {
    return this.opponentDiscipline(number)?.yellowCards ?? 0;
  }

  currentStintDuration(playerId: string): number {
    return this.currentStintDurations()[playerId] ?? 0;
  }

  opponentDirectRedsByNumber(number: number): number {
    return this.opponentDiscipline(number)?.directRedCards ?? 0;
  }

  opponentSecondYellowSendOffsByNumber(number: number): number {
    return this.opponentDiscipline(number)?.secondYellowSendOffs ?? 0;
  }

  isOpponentPlayerSentOff(number: number): boolean {
    return this.opponentDiscipline(number)?.sentOff ?? false;
  }

  constructor() {
    this.timer = setInterval(() => this.tick(), 200);
    this.destroyRef.onDestroy(() => this.stopTimer());
  }

  reset(): void {
    this.stopTimer();
    this.clockWrites = null;
    this.clockSaving.set(false);
    this.commandInProgress = false;
    this.now.set(Date.now());
    this.match.set(null);
    this.events.set([]);
    this.players.set([]);
    this.loading.set(false);
    this.saving.set(false);
    this.deleting.set(false);
    this.error.set(null);
    this.notice.set(null);
  }

  async load(matchId: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [match, events] = await Promise.all([
        this.matches.get(matchId),
        this.eventStore.listByMatch(matchId),
      ]);
      if (!match) {
        this.match.set(null);
        this.events.set([]);
        this.players.set([]);
        this.error.set('No se ha encontrado el partido.');
        return;
      }

      const players = await this.playerRepository.listByIds(match.squadPlayerIds);

      const now = Date.now();
      const frozen = freezeFinishedClock(match, now);
      const synchronized = synchronizeExpiredClock(frozen, now);
      this.now.set(now);
      if (synchronized !== match) {
        const newEvents =
          frozen === match
            ? this.transitionEvents(match, synchronized, 'STOP_CLOCK', events, now)
            : [];
        await this.eventStore.commit(synchronized, newEvents);
        events.push(...newEvents);
      }
      this.match.set(synchronized);
      this.events.set(events);
      this.players.set(players);
    } catch {
      this.error.set('No se ha podido cargar el partido.');
    } finally {
      this.loading.set(false);
    }
  }

  startClock(): Promise<void> {
    if (!this.canStartClock()) {
      this.error.set(
        this.match()?.status === 'ready'
          ? 'Selecciona un quinteto inicial válido para comenzar el partido.'
          : 'El partido no puede reanudarse con menos de 3 jugadores en un equipo.',
      );
      return Promise.resolve();
    }
    return this.changeClock(startMatchClock, 'START_CLOCK');
  }

  stopClock(): Promise<void> {
    return this.changeClock(stopMatchClock, 'STOP_CLOCK');
  }

  private async changeClock(
    command: (match: Match, now: number) => DomainResult<Match>,
    type: 'START_CLOCK' | 'STOP_CLOCK',
  ): Promise<void> {
    const before = this.match();
    const previous = this.clockWrites;
    if (!before || (this.commandInProgress && !previous)) return;
    const timestamp = Date.now();
    const result = command(before, timestamp);
    if (!result.ok) {
      this.error.set(result.error);
      return;
    }
    const history = this.events();
    const events = this.transitionEvents(before, result.value, type, history, timestamp);
    this.commandInProgress = true;
    this.clockSaving.set(true);
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    this.now.set(timestamp);
    this.match.set(result.value);
    this.events.set([...history, ...events]);

    // Each tap depends on the preceding transition. A failed write invalidates its successors.
    const write = (previous ?? Promise.resolve(true)).then(async (valid) => {
      if (!valid) return false;
      try {
        await this.eventStore.commit(result.value, events);
        return true;
      } catch {
        if (this.match()?.id === before.id) {
          this.now.set(Date.now());
          this.match.set(before);
          this.events.set(history);
          this.error.set('No se ha podido guardar el estado del reloj.');
        }
        return false;
      }
    });
    this.clockWrites = write;
    await write;
    if (this.clockWrites === write) {
      this.clockWrites = null;
      this.commandInProgress = false;
      this.clockSaving.set(false);
      this.saving.set(false);
    }
  }

  resetClock(): Promise<void> {
    return this.execute(resetMatchClock, 'RESET_CLOCK');
  }

  finishPeriod(): Promise<void> {
    return this.execute(finishPeriod, 'FINISH_PERIOD');
  }

  finishMatch(): Promise<void> {
    return this.execute(finishMatch, 'FINISH_MATCH');
  }

  startNextPeriod(): Promise<void> {
    return this.execute(startNextPeriod, 'START_NEXT_PERIOD');
  }

  async saveStartingLineup(playerIds: readonly string[]): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;

    const result = configureStartingLineup(match, playerIds, Date.now());
    if (!result.ok) {
      this.error.set(result.error);
      return false;
    }

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.eventStore.commit(result.value, []);
      this.match.set(result.value);
      return true;
    } catch {
      this.error.set('No se ha podido guardar el quinteto inicial.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async makeSubstitution(outPlayerId: string, inPlayerId: string): Promise<boolean> {
    const match = this.match();
    const state = this.derivedState();
    if (!match || !state || this.commandInProgress) {
      return false;
    }

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const result = createSubstitution({
        match,
        currentLineupPlayerIds: state.currentLineupPlayerIds,
        outPlayerId,
        inPlayerId,
        gameClockMs: projectRemaining(match.clock, timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
        sentOffPlayerIds: this.disciplinaryState().sentOffPlayerIds,
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }

      await this.eventStore.commit(result.value.match, [result.value.event]);
      this.now.set(timestamp);
      this.match.set(result.value.match);
      this.events.update((events) => [...events, result.value.event]);
      return true;
    } catch {
      this.error.set('No se ha podido guardar la sustitución.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  registerGoalFor(scorerPlayerId?: string): Promise<boolean> {
    return this.registerGoal('for', scorerPlayerId);
  }

  registerGoalAgainst(): Promise<boolean> {
    return this.registerGoal('against');
  }

  registerTeamFoul(
    playerId?: string,
    disciplinaryAction: DisciplinaryAction = 'none',
    countsAsAccumulatedFoul = true,
  ): Promise<boolean> {
    return this.registerFoul(
      'home',
      disciplinaryAction,
      playerId,
      undefined,
      countsAsAccumulatedFoul,
    );
  }

  registerOpponentFoul(
    disciplinaryAction: DisciplinaryAction = 'none',
    opponentPlayerNumber?: number,
    countsAsAccumulatedFoul = true,
    receivedByPlayerId?: string,
  ): Promise<boolean> {
    return this.registerFoul(
      'away',
      disciplinaryAction,
      undefined,
      opponentPlayerNumber,
      countsAsAccumulatedFoul,
      receivedByPlayerId,
    );
  }

  registerShot(playerId: string, outcome: 'on_target' | 'off_target'): Promise<boolean> {
    return this.registerShotOrSave('shot', playerId, outcome);
  }

  registerSave(playerId: string): Promise<boolean> {
    return this.registerShotOrSave('save', playerId);
  }

  private async registerShotOrSave(
    kind: 'shot' | 'save',
    playerId: string,
    outcome?: 'on_target' | 'off_target',
  ): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;
    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const input = {
        match,
        playerId,
        currentLineupPlayerIds: this.lineupPlayerIds(),
        gameClockMs: projectRemaining(match.clock, timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
      };
      const result =
        kind === 'shot' ? createShot({ ...input, outcome: outcome! }) : createSave(input);
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }
      await this.eventStore.commit(result.value.match, [result.value.event]);
      this.now.set(timestamp);
      this.match.set(result.value.match);
      this.events.update((events) => [...events, result.value.event]);
      return true;
    } catch {
      this.error.set(
        kind === 'shot'
          ? 'No se ha podido guardar el disparo.'
          : 'No se ha podido guardar la parada.',
      );
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async registerStandaloneDiscipline(
    team: FoulTeam,
    disciplinaryAction: BenchDisciplineAction,
    reason: DisciplineReason,
    playerId?: string,
    opponentPlayerNumber?: number,
  ): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;
    const homeSubject = this.disciplinaryState().players[playerId ?? ''];
    const awaySubject = this.disciplinaryState().opponentPlayers.find(
      (player) => player.jerseyNumber === opponentPlayerNumber,
    );
    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    const timestamp = Date.now();
    try {
      const result = createDisciplinarySanction({
        match,
        team,
        playerId,
        opponentPlayerNumber,
        disciplinaryAction,
        reason,
        currentLineupPlayerIds: this.lineupPlayerIds(),
        currentYellowCards:
          team === 'home' ? (homeSubject?.yellowCards ?? 0) : (awaySubject?.yellowCards ?? 0),
        subjectSentOff:
          team === 'home' ? (homeSubject?.sendOffs ?? 0) > 0 : (awaySubject?.sentOff ?? false),
        gameClockMs: projectRemaining(match.clock, timestamp),
        matchElapsedMs: this.matchElapsedAt(timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }
      await this.eventStore.commit(result.value.match, [result.value.event]);
      this.now.set(timestamp);
      this.match.set(result.value.match);
      this.events.update((events) => [...events, result.value.event]);
      return true;
    } catch {
      this.error.set('No se ha podido guardar la tarjeta.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async editDiscipline(command: EditDisciplineInput): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;
    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const result = await this.editDisciplineUseCase.execute({ ...command, matchId: match.id });
      this.match.set(result.match);
      this.events.update((events) =>
        events.map((event) => (event.id === result.event.id ? result.event : event)),
      );
      this.notice.set('Disciplina actualizada.');
      return true;
    } catch (error) {
      this.error.set(
        error instanceof Error ? error.message : 'No se ha podido actualizar la disciplina.',
      );
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async editYellowCard(eventId: string, newPlayerId: string): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;
    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const result = await this.editYellowCardUseCase.execute({
        matchId: match.id,
        eventId,
        newPlayerId,
      });
      this.match.set(result.match);
      this.events.update((events) =>
        events.map((event) => (event.id === result.event.id ? result.event : event)),
      );
      this.notice.set('Tarjeta amarilla actualizada.');
      return true;
    } catch (error) {
      this.error.set(editYellowCardErrorMessage(error));
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async editOpponentYellowCard(eventId: string, newOpponentPlayerNumber: number): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;
    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const result = await this.editYellowCardUseCase.execute({
        matchId: match.id,
        eventId,
        newOpponentPlayerNumber,
      });
      this.match.set(result.match);
      this.events.update((events) =>
        events.map((event) => (event.id === result.event.id ? result.event : event)),
      );
      this.notice.set('Dorsal de la tarjeta rival actualizado.');
      return true;
    } catch (error) {
      this.error.set(editYellowCardErrorMessage(error));
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async registerBenchDiscipline(
    team: FoulTeam,
    subject: BenchDisciplineSubject,
    disciplinaryAction: BenchDisciplineAction,
    reason: BenchDisciplineReason,
  ): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) return false;

    const subjectState = this.benchSubjectState(team, subject);
    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const result = createBenchDiscipline({
        match,
        team,
        ...subject,
        disciplinaryAction,
        reason,
        currentPeriodFoulCount: this.currentPeriodFouls()[team],
        currentLineupPlayerIds: this.lineupPlayerIds(),
        currentYellowCards: subjectState.yellowCards,
        subjectSentOff: subjectState.sentOff,
        gameClockMs: projectRemaining(match.clock, timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }

      await this.eventStore.commit(result.value.match, [result.value.event]);
      this.now.set(timestamp);
      this.match.set(result.value.match);
      this.events.update((events) => [...events, result.value.event]);
      return true;
    } catch {
      this.error.set('No se ha podido guardar la disciplina de banquillo.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async replaceSentOffPlayer(reductionEventId: string, playerId?: string): Promise<boolean> {
    const match = this.match();
    if (!match || match.status === 'finished' || this.commandInProgress) return false;

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const result = registerRedCardReplacement({
        match,
        reduction: this.disciplinaryState().reductions.find(
          (reduction) => reduction.eventId === reductionEventId,
        ),
        currentLineupPlayerIds: this.lineupPlayerIds(),
        sentOffPlayerIds: this.disciplinaryState().sentOffPlayerIds,
        playerId,
        gameClockMs: projectRemaining(match.clock, timestamp),
        matchElapsedMs: this.matchElapsedAt(timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }

      await this.eventStore.commit(result.value.match, [result.value.event]);
      this.now.set(timestamp);
      this.match.set(result.value.match);
      this.events.update((events) => [...events, result.value.event]);
      return true;
    } catch {
      this.error.set('No se ha podido guardar la reposición.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async undoLastEvent(): Promise<boolean> {
    const match = this.match();
    if (!match || match.status === 'finished' || this.commandInProgress) {
      return false;
    }

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const result = createUndoLastEvent({
        match,
        events: this.events(),
        gameClockMs: projectRemaining(match.clock, timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }

      await this.eventStore.commit(result.value.match, [result.value.event]);
      this.now.set(timestamp);
      this.match.set(result.value.match);
      this.events.update((events) => [...events, result.value.event]);
      this.notice.set(`Acción deshecha: ${undoLabel(result.value.targetEvent.type)}.`);
      return true;
    } catch {
      this.error.set('No se ha podido deshacer la última acción.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  async deleteCurrentMatch(): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) {
      return false;
    }

    this.commandInProgress = true;
    this.deleting.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      await this.deleteMatchService.execute(match.id);
      this.reset();
      return true;
    } catch {
      this.error.set('No se ha podido eliminar el partido. Los datos siguen guardados.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.deleting.set(false);
    }
  }

  private tick(): void {
    const match = this.match();
    if (!match?.clock.running) {
      return;
    }

    const now = Date.now();
    this.now.set(now);
    if (projectRemaining(match.clock, now) === 0 && !this.commandInProgress) {
      void this.execute(stopMatchClock, 'STOP_CLOCK');
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async registerGoal(side: GoalSide, scorerPlayerId?: string): Promise<boolean> {
    const match = this.match();
    const state = this.derivedState();
    if (!match || !state || this.commandInProgress) {
      return false;
    }

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const result = createGoal({
        match,
        side,
        scorerPlayerId,
        currentLineupPlayerIds: state.currentLineupPlayerIds,
        score: state.score,
        gameClockMs: projectRemaining(match.clock, timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
        matchElapsedMs: this.matchElapsedAt(timestamp),
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }

      let updatedMatch = result.value.match;
      const recordedEvents: MatchEvent[] = [result.value.event];
      if (shouldAutoStopClock(result.value.event.type) && updatedMatch.clock.running) {
        const stopped = stopMatchClock(updatedMatch, timestamp);
        if (!stopped.ok) {
          this.error.set(stopped.error);
          return false;
        }
        recordedEvents.push(
          ...this.transitionEvents(
            updatedMatch,
            stopped.value,
            'STOP_CLOCK',
            [...this.events(), ...recordedEvents],
            timestamp,
          ),
        );
        updatedMatch = stopped.value;
      }
      await this.eventStore.commit(updatedMatch, recordedEvents);
      this.now.set(timestamp);
      this.match.set(updatedMatch);
      this.events.update((events) => [...events, ...recordedEvents]);
      return true;
    } catch {
      this.error.set('No se ha podido guardar el gol.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  private async registerFoul(
    team: FoulTeam,
    disciplinaryAction: DisciplinaryAction,
    playerId?: string,
    opponentPlayerNumber?: number,
    countsAsAccumulatedFoul = true,
    receivedByPlayerId?: string,
  ): Promise<boolean> {
    const match = this.match();
    if (!match || this.commandInProgress) {
      return false;
    }

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const timestamp = Date.now();
    try {
      const result = createFoul({
        match,
        team,
        currentPeriodFoulCount: this.currentPeriodFouls()[team],
        playerId,
        receivedByPlayerId,
        opponentPlayerNumber,
        opponentPlayerYellowCards:
          this.disciplinaryState().opponentPlayers.find(
            (player) => player.jerseyNumber === opponentPlayerNumber,
          )?.yellowCards ?? 0,
        sentOffOpponentPlayerNumbers: this.disciplinaryState()
          .opponentPlayers.filter((player) => player.sentOff)
          .map((player) => player.jerseyNumber),
        currentLineupPlayerIds: this.lineupPlayerIds(),
        sentOffPlayerIds: this.disciplinaryState().sentOffPlayerIds,
        playerYellowCards: playerId
          ? (this.disciplinaryState().players[playerId]?.yellowCards ?? 0)
          : 0,
        disciplinaryAction,
        countsAsAccumulatedFoul,
        matchElapsedMs: this.matchElapsedAt(timestamp),
        gameClockMs: projectRemaining(match.clock, timestamp),
        timestamp,
        sequence: this.nextSequence(this.events()),
        eventId: createId(),
      });
      if (!result.ok) {
        this.error.set(result.error);
        return false;
      }

      let updatedMatch = result.value.match;
      const recordedEvents: MatchEvent[] = [result.value.event];
      if (
        team === 'home' &&
        shouldAutoStopClock(result.value.event.type) &&
        updatedMatch.clock.running
      ) {
        const stopped = stopMatchClock(updatedMatch, timestamp);
        if (!stopped.ok) {
          this.error.set(stopped.error);
          return false;
        }
        recordedEvents.push(
          ...this.transitionEvents(
            updatedMatch,
            stopped.value,
            'STOP_CLOCK',
            [...this.events(), ...recordedEvents],
            timestamp,
          ),
        );
        updatedMatch = stopped.value;
      }
      await this.eventStore.commit(updatedMatch, recordedEvents);
      this.now.set(timestamp);
      this.match.set(updatedMatch);
      this.events.update((events) => [...events, ...recordedEvents]);
      return true;
    } catch {
      this.error.set('No se ha podido guardar la falta.');
      return false;
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  private async execute(
    command: (match: Match, now: number) => DomainResult<Match>,
    eventCommand: MatchClockCommand,
  ): Promise<void> {
    const match = this.match();
    if (!match || this.commandInProgress) {
      return;
    }

    this.commandInProgress = true;
    this.saving.set(true);
    this.error.set(null);
    this.notice.set(null);
    const now = Date.now();
    try {
      const result = command(match, now);
      if (!result.ok) {
        this.error.set(result.error);
        return;
      }
      const events = this.transitionEvents(match, result.value, eventCommand, this.events(), now);
      await this.eventStore.commit(result.value, events);
      this.now.set(now);
      this.match.set(result.value);
      this.events.update((current) => [...current, ...events]);
    } catch {
      this.error.set('No se ha podido guardar el estado del reloj.');
    } finally {
      this.commandInProgress = false;
      this.saving.set(false);
    }
  }

  private transitionEvents(
    before: Match,
    after: Match,
    command: MatchClockCommand,
    currentEvents: readonly MatchEvent[],
    timestamp: number,
  ): MatchEvent[] {
    const nextSequence = this.nextSequence(currentEvents);
    return createEventsForTransition({
      before,
      after,
      command,
      nextSequence,
      timestamp,
      createId,
    });
  }

  private nextSequence(currentEvents: readonly MatchEvent[]): number {
    return currentEvents.reduce((maximum, event) => Math.max(maximum, event.sequence), 0) + 1;
  }

  private matchElapsedAt(timestamp: number): number {
    const state = this.derivedState();
    const match = this.match();
    if (!state || !match) return 0;
    const remainingMs = projectRemaining(match.clock, timestamp);
    const currentSegment =
      state.clockRunning && state.runningSegmentStartedAtGameClockMs !== null
        ? Math.max(0, state.runningSegmentStartedAtGameClockMs - remainingMs)
        : 0;
    return state.completedElapsedMs + currentSegment;
  }

  private opponentDiscipline(number: number) {
    return this.disciplinaryState().opponentPlayers.find(
      (player) => player.jerseyNumber === number,
    );
  }

  private benchSubjectState(
    team: FoulTeam,
    subject: BenchDisciplineSubject,
  ): { yellowCards: number; sentOff: boolean } {
    const discipline = this.disciplinaryState();
    if (subject.subjectKind === 'player') {
      const player = discipline.players[subject.playerId];
      return { yellowCards: player?.yellowCards ?? 0, sentOff: player?.sendOffs ? true : false };
    }
    if (subject.subjectKind === 'opponentPlayer') {
      const player = discipline.opponentPlayers.find(
        (item) => item.jerseyNumber === subject.opponentPlayerNumber,
      );
      return { yellowCards: player?.yellowCards ?? 0, sentOff: player?.sentOff ?? false };
    }
    const identityKey = createStaffIdentityKey(team, subject.staffRole, subject.staffName);
    const staff = discipline.staffMembers.find((item) => item.identityKey === identityKey);
    return { yellowCards: staff?.yellowCards ?? 0, sentOff: staff?.sentOff ?? false };
  }
}

function undoLabel(type: MatchEvent['type']): string {
  switch (type) {
    case 'GOAL_FOR':
      return 'gol a favor';
    case 'GOAL_AGAINST':
      return 'gol en contra';
    case 'FOUL':
      return 'falta';
    case 'SHOT':
      return 'disparo';
    case 'SAVE':
      return 'parada';
    case 'BENCH_DISCIPLINE':
      return 'disciplina de banquillo';
    case 'SUBSTITUTION':
      return 'sustitución';
    case 'RED_CARD_REPLACEMENT':
      return 'reposición tras expulsión';
    default:
      return 'última acción';
  }
}

function labelFor(match: Match | null): string {
  switch (match?.status) {
    case 'ready':
      return 'Partido preparado';
    case 'firstHalf':
      return 'Primera parte';
    case 'halftime':
      return 'Descanso';
    case 'secondHalf':
      return 'Segunda parte';
    case 'finished':
      return 'Partido finalizado';
    default:
      return '';
  }
}

function editYellowCardErrorMessage(error: unknown): string {
  if (
    error instanceof YellowCardNotFoundError ||
    error instanceof InvalidDisciplinaryPlayerError ||
    error instanceof PlayerNotInMatchError ||
    error instanceof MatchReadonlyError ||
    error instanceof DisciplineUpdateError
  ) {
    return error.message;
  }
  return 'No se ha podido actualizar la tarjeta.';
}
