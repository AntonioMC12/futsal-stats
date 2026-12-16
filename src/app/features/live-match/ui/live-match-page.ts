import { LiveVideo } from '../../video-clips/ui/live-video';
import { shouldAutoStopClock } from '../domain/event-clock-policy';
import { selectActiveEvents } from '../domain/derived-match-state';
import { countsAsAccumulatedFoul } from '../domain/futsal-rules';
import { FoulEvent } from '../../../shared/models/match-event';
import { Component, computed, effect, HostListener, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { formatGameClock } from '../../../core/clock/match-clock';
import {
  BenchDisciplineAction,
  BenchDisciplineReason,
  DisciplinaryAction,
  DisciplineReason,
  FoulTeam,
  MatchEventType,
  StaffRole,
} from '../../../shared/models/match-event';
import { LiveMatchStore } from '../application/live-match.store';
import { MatchCsvExportService } from '../../matches/application/match-csv-export.service';
import { SystemNotificationService } from '../../../core/notifications/system-notification.service';
import { BenchDisciplineSubject, createStaffIdentityKey } from '../domain/bench-discipline';
import { PlayerMatchDetailComponent } from './player-match-detail';
import type { PlayerMatchStatistics } from '../domain/match-statistics';
import type { EditableYellowCardViewItem } from '../domain/discipline-view';
import { MatchDate, matchDateTimestamp } from '../../../shared/models/match';
import { OfflineSyncService } from '../../../core/sync/offline-sync.service';

type MatchOverlay = 'statistics' | 'events' | 'discipline' | 'more';

const DISABLED_SYNC = {
  state: signal<'disabled'>('disabled').asReadonly(),
  online: signal(true).asReadonly(),
  failedCount: signal(0).asReadonly(),
  failures: signal<readonly { label: string; message: string }[]>([]).asReadonly(),
  statusLabel: signal('Solo en este dispositivo').asReadonly(),
  retryFailed: async () => undefined,
  syncNow: async () => undefined,
};

@Component({
  selector: 'app-live-match-page',
  imports: [LiveVideo, RouterLink, PlayerMatchDetailComponent],
  providers: [LiveMatchStore],
  templateUrl: './live-match-page.html',
})
export class LiveMatchPage {
  protected readonly store = inject(LiveMatchStore);
  protected readonly csvExporter = inject(MatchCsvExportService);
  protected readonly sync = inject(OfflineSyncService, { optional: true }) ?? DISABLED_SYNC;
  private readonly router = inject(Router);
  private readonly notifications = inject(SystemNotificationService);
  protected readonly selectedOutPlayerId = signal<string | null>(null);
  protected readonly substituting = signal(false);
  protected readonly confirmAbandon = signal(false);
  protected readonly confirmFinish = signal(false);
  protected readonly foulTeam = signal<FoulTeam | null>(null);
  protected readonly foulMode = signal<'foul' | 'card'>('foul');
  protected readonly foulAccumulated = signal(true);
  protected readonly standaloneDisciplineReason = signal<DisciplineReason>('protest');
  protected readonly selectedFoulPlayerId = signal<string | null>(null);
  protected readonly disciplineSaving = signal(false);
  protected readonly replacingReductionId = signal<string | null>(null);
  protected readonly pendingOpponentAction = signal<DisciplinaryAction | null>(null);
  protected readonly selectedOpponentNumber = signal<number | null>(null);
  protected readonly opponentNumberInput = signal('');
  protected readonly goalSelectorOpen = signal(false);
  protected readonly shotSaveMode = signal<'shot' | 'save' | null>(null);
  protected readonly shotSavePlayerId = signal<string | null>(null);
  protected readonly shotSaveSaving = signal(false);
  protected readonly receivedByPlayerId = signal<string | null>(null);
  protected readonly goalSaving = signal(false);
  protected readonly activeOverlay = signal<MatchOverlay | null>(null);
  protected readonly initialLineupOpen = signal(false);
  protected readonly initialLineupIds = signal<Set<string>>(new Set());
  protected readonly initialLineupCount = computed(() => this.initialLineupIds().size);
  protected readonly detailPlayerId = signal<string | null>(null);
  protected readonly editingYellowCardId = signal<string | null>(null);
  protected readonly disciplineFouls = computed(() =>
    selectActiveEvents(this.store.events())
      .filter((event): event is FoulEvent => event.type === 'FOUL')
      .reverse(),
  );
  protected readonly editingFoulId = signal<string | null>(null);
  protected readonly editingFoul = computed(() =>
    this.disciplineFouls().find((event) => event.id === this.editingFoulId()),
  );
  protected readonly correctedFoulPlayer = signal('');
  protected readonly correctedFoulNumber = signal('');
  protected readonly correctedFoulAccumulated = signal(true);
  protected readonly foulCorrectionValid = computed(() => {
    const foul = this.editingFoul();
    if (!foul) return false;
    if (foul.team === 'home')
      return this.store.players().some((player) => player.id === this.correctedFoulPlayer());
    const number = this.correctedFoulNumber().trim();
    return number === ''
      ? !foul.disciplinaryAction || foul.disciplinaryAction === 'none'
      : Number.isSafeInteger(Number(number)) && Number(number) >= 1 && Number(number) <= 999;
  });
  protected readonly editYellowCardPlayerId = signal<string | null>(null);
  protected readonly editYellowCardOpponentNumber = signal('');
  protected readonly editYellowCardSearch = signal('');
  protected readonly editingYellowCard = computed(() =>
    this.store
      .disciplineView()
      .editableYellowCards.find((card) => card.eventId === this.editingYellowCardId()),
  );
  protected readonly eligibleYellowCardPlayers = computed(() => {
    const search = this.editYellowCardSearch().trim().toLocaleLowerCase('es-ES');
    return [...this.store.players()]
      .filter(
        (player) =>
          !search ||
          player.name.toLocaleLowerCase('es-ES').includes(search) ||
          String(player.number).includes(search),
      )
      .sort((left, right) => left.number - right.number || left.name.localeCompare(right.name));
  });
  protected readonly editYellowCardOpponentNumberValid = computed(() => {
    const value = Number(this.editYellowCardOpponentNumber());
    return Number.isSafeInteger(value) && value >= 1 && value <= 999;
  });
  protected readonly yellowCardAssignmentChanged = computed(() => {
    const card = this.editingYellowCard();
    if (!card) return false;
    return card.team === 'home'
      ? Boolean(this.editYellowCardPlayerId()) && this.editYellowCardPlayerId() !== card.playerId
      : this.editYellowCardOpponentNumberValid() &&
          Number(this.editYellowCardOpponentNumber()) !== card.opponentPlayerNumber;
  });
  protected playerDetailTrigger: HTMLElement | null = null;
  protected readonly benchDisciplineOpen = signal(false);
  protected readonly benchDisciplineTeam = signal<FoulTeam>('home');
  protected readonly benchMemberKind = signal<'player' | 'staff'>('player');
  protected readonly selectedBenchPlayerId = signal<string | null>(null);
  protected readonly selectedBenchOpponentNumber = signal<number | null>(null);
  protected readonly benchOpponentNumberInput = signal('');
  protected readonly benchStaffRole = signal<StaffRole>('headCoach');
  protected readonly benchStaffName = signal('');
  protected readonly benchDisciplineAction = signal<BenchDisciplineAction>('yellow');
  protected readonly benchDisciplineReason = signal<BenchDisciplineReason>('protest');
  protected readonly staffRoles: readonly { value: StaffRole; label: string }[] = [
    { value: 'headCoach', label: 'Entrenador' },
    { value: 'assistantCoach', label: '2.º entrenador' },
    { value: 'delegate', label: 'Delegado' },
    { value: 'fitnessCoach', label: 'Preparador físico' },
    { value: 'physiotherapist', label: 'Fisioterapeuta' },
    { value: 'doctor', label: 'Médico' },
    { value: 'other', label: 'Otro' },
  ];
  private substitutionTrigger: HTMLElement | null = null;
  private goalTrigger: HTMLElement | null = null;
  private editYellowCardTrigger: HTMLElement | null = null;
  readonly matchId = input.required<string>();
  protected readonly substitutionOutPlayer = computed(() =>
    this.store.currentLineup().find((player) => player.id === this.selectedOutPlayerId()),
  );
  protected readonly selectedFoulPlayer = computed(() =>
    this.store.players().find((player) => player.id === this.selectedFoulPlayerId()),
  );
  protected readonly selectedPlayerYellowCards = computed(() => {
    const playerId = this.selectedFoulPlayerId();
    return playerId ? (this.store.disciplinaryState().players[playerId]?.yellowCards ?? 0) : 0;
  });
  protected readonly opponentNumberValid = computed(() => {
    if (this.selectedOpponentNumber() !== null) return true;
    if (this.pendingOpponentAction() === 'secondYellow') return false;
    const value = Number(this.opponentNumberInput());
    return Number.isSafeInteger(value) && value >= 1 && value <= 999;
  });
  protected readonly benchSubject = computed<BenchDisciplineSubject | null>(() => {
    if (this.benchMemberKind() === 'staff') {
      return {
        subjectKind: 'staff',
        staffRole: this.benchStaffRole(),
        staffName: this.benchStaffName() || undefined,
      };
    }
    if (this.benchDisciplineTeam() === 'home') {
      const playerId = this.selectedBenchPlayerId();
      return playerId ? { subjectKind: 'player', playerId } : null;
    }
    const selected = this.selectedBenchOpponentNumber();
    const number = selected ?? Number(this.benchOpponentNumberInput());
    return Number.isSafeInteger(number) && number >= 1 && number <= 999
      ? { subjectKind: 'opponentPlayer', opponentPlayerNumber: number }
      : null;
  });
  protected readonly benchSubjectDiscipline = computed(() => {
    const subject = this.benchSubject();
    if (!subject) return { yellowCards: 0, sentOff: false };
    const discipline = this.store.disciplinaryState();
    if (subject.subjectKind === 'player') {
      const player = discipline.players[subject.playerId];
      return { yellowCards: player?.yellowCards ?? 0, sentOff: (player?.sendOffs ?? 0) > 0 };
    }
    if (subject.subjectKind === 'opponentPlayer') {
      const player = discipline.opponentPlayers.find(
        (item) => item.jerseyNumber === subject.opponentPlayerNumber,
      );
      return { yellowCards: player?.yellowCards ?? 0, sentOff: player?.sentOff ?? false };
    }
    const key = createStaffIdentityKey(
      this.benchDisciplineTeam(),
      subject.staffRole,
      subject.staffName,
    );
    const staff = discipline.staffMembers.find((item) => item.identityKey === key);
    return { yellowCards: staff?.yellowCards ?? 0, sentOff: staff?.sentOff ?? false };
  });
  protected readonly benchSubjectLabel = computed(() => {
    const subject = this.benchSubject();
    if (!subject) return 'Selecciona una persona';
    if (subject.subjectKind === 'player') {
      const player = this.store.players().find((item) => item.id === subject.playerId);
      return player ? `#${player.number} ${player.name}` : 'Jugador';
    }
    if (subject.subjectKind === 'opponentPlayer') return `Rival #${subject.opponentPlayerNumber}`;
    return `${this.staffRoleLabel(subject.staffRole)}${subject.staffName ? ` · ${subject.staffName.trim()}` : ''}`;
  });
  protected readonly benchSubmissionValid = computed(() => {
    const subject = this.benchSubject();
    const discipline = this.benchSubjectDiscipline();
    const action = this.benchDisciplineAction();
    return (
      subject !== null &&
      !discipline.sentOff &&
      (action === 'yellow' ? discipline.yellowCards === 0 : true) &&
      (action === 'secondYellow' ? discipline.yellowCards === 1 : true)
    );
  });
  protected readonly activeBenchStaff = computed(() =>
    this.store
      .disciplinaryState()
      .staffMembers.filter((staff) => staff.team === this.benchDisciplineTeam() && !staff.sentOff),
  );
  protected readonly clockFabVisible = computed(() => {
    const match = this.store.match();
    return (
      match?.status === 'ready' ||
      ((match?.status === 'firstHalf' || match?.status === 'secondHalf') &&
        this.store.remainingMs() > 0)
    );
  });
  protected readonly clockFabLabel = computed(() =>
    this.store.match()?.status === 'ready'
      ? 'Iniciar partido'
      : this.store.clockRunning()
        ? 'Pausar reloj'
        : 'Iniciar reloj',
  );
  protected readonly clockFabPulsing = computed(
    () => !this.store.clockRunning() && this.store.canStartClock() && !this.store.saving(),
  );
  protected readonly isLiveMatchPaused = computed(() => {
    const match = this.store.match();
    const isPlayablePeriod = match?.status === 'firstHalf' || match?.status === 'secondHalf';
    return isPlayablePeriod && !this.store.clockRunning() && this.store.remainingMs() > 0;
  });
  protected readonly compactPeriodLabel = computed(() => {
    switch (this.store.match()?.status) {
      case 'ready':
        return 'Preparado';
      case 'firstHalf':
        return '1.ª parte';
      case 'halftime':
        return 'Descanso';
      case 'secondHalf':
        return '2.ª parte';
      case 'finished':
        return 'Finalizado';
      default:
        return '';
    }
  });
  protected readonly compactStatsPeriodLabel = computed(() => {
    const period = this.store.match()?.currentPeriod ?? 1;
    return period === 1 ? '1.ª parte' : period === 2 ? '2.ª parte' : `Periodo ${period}`;
  });
  protected readonly syncFailureDetails = computed(() =>
    this.sync
      .failures()
      .map((failure) => `${failure.label}: ${failure.message}`)
      .join('\n'),
  );

  constructor() {
    effect(() => {
      this.detailPlayerId.set(null);
      void this.store.load(this.matchId());
    });
  }

  protected openPlayerDetail(playerId: string, event: Event): void {
    const row = event.currentTarget as HTMLElement;
    this.playerDetailTrigger = row.querySelector<HTMLButtonElement>('.player-detail-trigger');
    this.detailPlayerId.set(playerId);
  }

  protected openInitialLineup(): void {
    const match = this.store.match();
    if (match?.status !== 'ready') return;
    this.initialLineupIds.set(new Set(match.startingLineupPlayerIds));
    this.initialLineupOpen.set(true);
  }

  protected toggleInitialLineupPlayer(playerId: string): void {
    const selection = new Set(this.initialLineupIds());
    if (selection.has(playerId)) {
      selection.delete(playerId);
    } else if (selection.size < 5) {
      selection.add(playerId);
    }
    this.initialLineupIds.set(selection);
  }

  protected async confirmInitialLineup(): Promise<void> {
    if (this.initialLineupCount() !== 5) return;
    if (await this.store.saveStartingLineup([...this.initialLineupIds()])) {
      this.initialLineupOpen.set(false);
    }
  }

  protected cancelInitialLineup(): void {
    if (!this.store.saving()) this.initialLineupOpen.set(false);
  }

  protected selectOutPlayer(playerId: string, event: Event): void {
    if (!this.store.canSubstitute() || this.store.saving()) {
      return;
    }
    const trigger = event.currentTarget as HTMLElement;
    this.substitutionTrigger = trigger;
    this.selectedOutPlayerId.set(playerId);
  }

  protected async substituteWith(inPlayerId: string): Promise<void> {
    const outPlayerId = this.selectedOutPlayerId();
    if (!outPlayerId || this.substituting()) {
      return;
    }

    this.substituting.set(true);
    try {
      if (await this.store.makeSubstitution(outPlayerId, inPlayerId)) {
        this.showActionFeedback('Cambio realizado');
        this.cancelSubstitution();
      }
    } finally {
      this.substituting.set(false);
    }
  }

  protected cancelSubstitution(): void {
    this.selectedOutPlayerId.set(null);
    const trigger = this.substitutionTrigger;
    this.substitutionTrigger = null;
    queueMicrotask(() => trigger?.focus());
  }

  protected toggleClock(): void {
    if (this.store.saving() && !this.store.clockSaving()) {
      return;
    }
    if (this.store.clockRunning()) {
      void this.store.stopClock();
    } else {
      void this.store.startClock();
    }
  }

  protected openGoalSelector(event: Event): void | Promise<void> {
    if (!this.store.canRegisterGoal() || this.store.saving()) return;
    const trigger = event.currentTarget as HTMLElement;
    return this.runAfterClockStopped('GOAL_FOR', () => {
      this.goalTrigger = trigger;
      this.goalSelectorOpen.set(true);
    });
  }

  protected async submitGoal(scorerPlayerId?: string): Promise<void> {
    if (this.goalSaving()) return;
    this.goalSaving.set(true);
    try {
      if (await this.store.registerGoalFor(scorerPlayerId)) {
        this.showActionFeedback('Gol registrado');
        this.closeGoalSelector();
      }
    } finally {
      this.goalSaving.set(false);
    }
  }

  protected cancelGoalSelector(): void {
    if (this.goalSaving()) return;
    this.closeGoalSelector();
  }

  protected foulLabel(foul: FoulEvent): string {
    if (foul.team === 'away') {
      const number = foul.foulOpponentPlayerNumber ?? foul.opponentPlayerNumber;
      return number === undefined ? 'Rival · Sin dorsal' : `Rival · #${number}`;
    }
    const player = this.store
      .players()
      .find((item) => item.id === (foul.foulPlayerId ?? foul.playerId));
    return player ? `Nosotros · #${player.number} ${player.name}` : 'Nosotros · Sin jugador';
  }

  protected openFoulEditor(foul: FoulEvent, event: Event): void {
    if (this.store.match()?.status === 'finished' || this.store.saving()) return;
    this.editYellowCardTrigger = event.currentTarget as HTMLElement;
    this.store.error.set(null);
    this.editingFoulId.set(foul.id);
    this.correctedFoulPlayer.set(foul.foulPlayerId ?? foul.playerId ?? '');
    const number = foul.foulOpponentPlayerNumber ?? foul.opponentPlayerNumber;
    this.correctedFoulNumber.set(number === undefined ? '' : String(number));
    this.correctedFoulAccumulated.set(countsAsAccumulatedFoul(foul));
  }

  protected closeFoulEditor(): void {
    if (this.store.saving()) return;
    this.editingFoulId.set(null);
    const trigger = this.editYellowCardTrigger;
    this.editYellowCardTrigger = null;
    queueMicrotask(() => trigger?.focus());
  }

  protected async saveFoulCorrection(remove = false): Promise<void> {
    const foul = this.editingFoul();
    if (!foul || this.store.saving() || (!remove && !this.foulCorrectionValid())) return;
    const saved = await this.store.editDiscipline(
      remove
        ? { eventId: foul.id, action: 'removeFoul' }
        : {
            eventId: foul.id,
            action: 'editFoul',
            playerId: this.correctedFoulPlayer(),
            opponentPlayerNumber:
              this.correctedFoulNumber().trim() === ''
                ? undefined
                : Number(this.correctedFoulNumber()),
            accumulated: this.correctedFoulAccumulated(),
          },
    );
    if (saved) {
      this.notifications.success(remove ? 'Falta anulada' : 'Falta actualizada');
      this.closeFoulEditor();
    }
  }

  protected async removeYellowCard(): Promise<void> {
    const eventId = this.editingYellowCardId();
    if (!eventId || this.store.saving()) return;
    if (await this.store.editDiscipline({ eventId, action: 'removeYellow' })) {
      this.notifications.success('Amarilla retirada');
      this.closeYellowCardEditor();
    }
  }

  protected openYellowCardEditor(card: EditableYellowCardViewItem, event: Event): void {
    if (this.store.match()?.status === 'finished' || this.store.saving()) return;
    this.editYellowCardTrigger = event.currentTarget as HTMLElement;
    this.store.error.set(null);
    this.editingYellowCardId.set(card.eventId);
    this.editYellowCardPlayerId.set(card.playerId ?? null);
    this.editYellowCardOpponentNumber.set(
      card.opponentPlayerNumber === undefined ? '' : String(card.opponentPlayerNumber),
    );
    this.editYellowCardSearch.set('');
  }

  protected editableYellowCardsForPlayer(playerId: string): EditableYellowCardViewItem[] {
    return this.store
      .disciplineView()
      .editableYellowCards.filter((card) => card.playerId === playerId);
  }

  protected editableYellowCardsForOpponent(
    opponentPlayerNumber: number,
  ): EditableYellowCardViewItem[] {
    return this.store
      .disciplineView()
      .editableYellowCards.filter(
        (card) => card.team === 'away' && card.opponentPlayerNumber === opponentPlayerNumber,
      );
  }

  protected cancelYellowCardEditor(): void {
    if (this.store.saving()) return;
    this.closeYellowCardEditor();
  }

  protected async saveYellowCardPlayer(): Promise<void> {
    const eventId = this.editingYellowCardId();
    const card = this.editingYellowCard();
    if (!eventId || !card || !this.yellowCardAssignmentChanged() || this.store.saving()) return;
    const saved =
      card.team === 'home'
        ? await this.store.editYellowCard(eventId, this.editYellowCardPlayerId()!)
        : await this.store.editOpponentYellowCard(
            eventId,
            Number(this.editYellowCardOpponentNumber()),
          );
    if (saved) {
      this.notifications.success('Tarjeta amarilla actualizada');
      this.closeYellowCardEditor();
    }
  }

  private closeYellowCardEditor(): void {
    this.editingYellowCardId.set(null);
    this.editYellowCardPlayerId.set(null);
    this.editYellowCardOpponentNumber.set('');
    this.editYellowCardSearch.set('');
    const trigger = this.editYellowCardTrigger;
    this.editYellowCardTrigger = null;
    queueMicrotask(() => trigger?.focus());
  }

  private closeGoalSelector(): void {
    this.goalSelectorOpen.set(false);
    const trigger = this.goalTrigger;
    this.goalTrigger = null;
    queueMicrotask(() => trigger?.focus());
  }

  protected registerGoalAgainst(): void | Promise<void> {
    if (!this.store.canRegisterGoal() || this.store.saving()) return;
    return this.runAfterClockStopped('GOAL_AGAINST', async () => {
      const activeReductionIds = new Set(
        this.store
          .ourReductions()
          .filter((reduction) => reduction.status === 'active')
          .map((reduction) => reduction.eventId),
      );
      if (await this.store.registerGoalAgainst()) {
        const releasedReduction = this.store
          .ourReductions()
          .find(
            (reduction) =>
              activeReductionIds.has(reduction.eventId) &&
              reduction.status === 'replacementAllowed' &&
              reduction.releasedReason === 'opponentGoal',
          );
        if (releasedReduction) {
          this.replacingReductionId.set(releasedReduction.eventId);
          this.showActionFeedback('Gol rival registrado. Puedes reponer un jugador');
        } else {
          this.showActionFeedback('Gol rival registrado');
        }
      }
    });
  }

  protected openShotSave(mode: 'shot' | 'save'): void {
    if (
      !this.store.canRegisterGoal() ||
      this.store.saving() ||
      this.store.match()?.statisticsSchemaVersion !== 2
    )
      return;
    this.shotSaveMode.set(mode);
    this.shotSavePlayerId.set(null);
  }

  protected closeShotSave(): void {
    if (this.shotSaveSaving()) return;
    this.shotSaveMode.set(null);
    this.shotSavePlayerId.set(null);
  }

  protected async submitShotSave(outcome?: 'on_target' | 'off_target'): Promise<void> {
    const mode = this.shotSaveMode();
    const playerId = this.shotSavePlayerId();
    if (!mode || !playerId || this.shotSaveSaving() || (mode === 'shot' && !outcome)) return;
    this.shotSaveSaving.set(true);
    try {
      const saved =
        mode === 'shot'
          ? await this.store.registerShot(playerId, outcome!)
          : await this.store.registerSave(playerId);
      if (saved) {
        this.showActionFeedback(mode === 'shot' ? 'Disparo registrado' : 'Parada registrada');
        this.shotSaveMode.set(null);
        this.shotSavePlayerId.set(null);
      }
    } finally {
      this.shotSaveSaving.set(false);
    }
  }

  protected async undoLastAction(): Promise<void> {
    if (await this.store.undoLastEvent()) {
      this.notifications.info(this.store.notice() ?? 'Acción deshecha');
    }
  }

  protected openFoul(team: FoulTeam, mode: 'foul' | 'card' = 'foul'): void | Promise<void> {
    if (!this.store.canRegisterFoul() || this.store.saving()) return;
    const open = () => {
      this.selectedFoulPlayerId.set(null);
      this.receivedByPlayerId.set(null);
      this.foulMode.set(mode);
      this.foulAccumulated.set(true);
      this.standaloneDisciplineReason.set('protest');
      this.resetOpponentSelection();
      this.foulTeam.set(team);
    };
    if (team === 'away' && mode === 'foul') return open();
    return this.runAfterClockStopped('FOUL', open);
  }

  protected openBenchDiscipline(): void | Promise<void> {
    if (!this.store.canRegisterBenchDiscipline() || this.store.saving()) return;
    return this.runAfterClockStopped('BENCH_DISCIPLINE', () => {
      this.resetBenchDiscipline();
      this.benchDisciplineOpen.set(true);
    });
  }

  protected cancelBenchDiscipline(): void {
    if (this.disciplineSaving()) return;
    this.benchDisciplineOpen.set(false);
    this.resetBenchDiscipline();
  }

  protected selectBenchTeam(team: FoulTeam): void {
    this.benchDisciplineTeam.set(team);
    this.selectedBenchPlayerId.set(null);
    this.selectedBenchOpponentNumber.set(null);
    this.benchOpponentNumberInput.set('');
  }

  protected selectBenchMemberKind(kind: 'player' | 'staff'): void {
    this.benchMemberKind.set(kind);
    this.selectedBenchPlayerId.set(null);
    this.selectedBenchOpponentNumber.set(null);
    this.benchOpponentNumberInput.set('');
  }

  protected async submitBenchDiscipline(): Promise<void> {
    const subject = this.benchSubject();
    if (!subject || !this.benchSubmissionValid() || this.disciplineSaving()) return;
    this.disciplineSaving.set(true);
    try {
      if (
        await this.store.registerBenchDiscipline(
          this.benchDisciplineTeam(),
          subject,
          this.benchDisciplineAction(),
          this.benchDisciplineReason(),
        )
      ) {
        this.showActionFeedback('Disciplina de banquillo registrada');
        this.benchDisciplineOpen.set(false);
        this.resetBenchDiscipline();
      }
    } finally {
      this.disciplineSaving.set(false);
    }
  }

  protected cancelFoul(): void {
    if (this.disciplineSaving()) return;
    this.foulTeam.set(null);
    this.selectedFoulPlayerId.set(null);
    this.receivedByPlayerId.set(null);
    this.resetOpponentSelection();
  }

  protected chooseFoulAction(action: DisciplinaryAction): void {
    if (this.foulMode() === 'card' && action === 'none') return;
    if (this.foulTeam() === 'away' && action !== 'none') {
      this.pendingOpponentAction.set(action);
      this.selectedOpponentNumber.set(null);
      this.opponentNumberInput.set('');
      return;
    }
    void this.submitFoul(action);
  }

  protected async submitOpponentCard(): Promise<void> {
    const action = this.pendingOpponentAction();
    if (!action) return;
    const selected = this.selectedOpponentNumber();
    const number = selected ?? Number(this.opponentNumberInput());
    await this.submitFoul(action, number);
  }

  protected selectOpponentNumber(number: number): void {
    this.selectedOpponentNumber.set(number);
    this.opponentNumberInput.set('');
  }

  protected opponentOptionDisabled(number: number): boolean {
    const player = this.store
      .disciplinaryState()
      .opponentPlayers.find((item) => item.jerseyNumber === number);
    const action = this.pendingOpponentAction();
    return (
      !player ||
      player.sentOff ||
      (action === 'yellow' && player.yellowCards > 0) ||
      (action === 'secondYellow' && player.yellowCards !== 1)
    );
  }

  protected async submitFoul(
    action: DisciplinaryAction,
    opponentPlayerNumber?: number,
  ): Promise<void> {
    const team = this.foulTeam();
    if (!team || this.disciplineSaving()) return;
    this.disciplineSaving.set(true);
    try {
      if (this.foulMode() === 'card' && this.store.clockRunning()) {
        await this.store.stopClock();
        if (this.store.clockRunning()) return;
      }
      const saved =
        this.foulMode() === 'card' && action !== 'none'
          ? await this.store.registerStandaloneDiscipline(
              team,
              action,
              this.standaloneDisciplineReason(),
              this.selectedFoulPlayerId() ?? undefined,
              opponentPlayerNumber,
            )
          : team === 'home'
            ? await this.store.registerTeamFoul(
                this.selectedFoulPlayerId() ?? undefined,
                action,
                this.foulAccumulated(),
              )
            : await this.store.registerOpponentFoul(
                action,
                opponentPlayerNumber,
                this.foulAccumulated(),
                this.receivedByPlayerId() ?? undefined,
              );
      if (saved) {
        this.showActionFeedback(
          this.foulMode() === 'card' || action !== 'none'
            ? 'Tarjeta registrada'
            : 'Falta registrada',
        );
        this.cancelFoulAfterSave();
      }
    } finally {
      this.disciplineSaving.set(false);
    }
  }

  protected openReplacement(reductionEventId: string): void | Promise<void> {
    if (this.store.saving()) return;
    return this.runAfterClockStopped('RED_CARD_REPLACEMENT', () =>
      this.replacingReductionId.set(reductionEventId),
    );
  }

  protected cancelReplacement(): void {
    if (!this.disciplineSaving()) this.replacingReductionId.set(null);
  }

  protected async replaceWith(playerId: string): Promise<void> {
    const reductionId = this.replacingReductionId();
    if (!reductionId || this.disciplineSaving()) return;
    this.disciplineSaving.set(true);
    try {
      if (await this.store.replaceSentOffPlayer(reductionId, playerId)) {
        this.replacingReductionId.set(null);
      }
    } finally {
      this.disciplineSaving.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  protected closeSubstitutionOnEscape(): void {
    if (this.editingFoulId()) {
      this.closeFoulEditor();
    } else if (this.editingYellowCardId() && !this.store.saving()) {
      this.cancelYellowCardEditor();
    } else if (this.initialLineupOpen() && !this.store.saving()) {
      this.cancelInitialLineup();
    } else if (this.detailPlayerId()) {
      this.detailPlayerId.set(null);
    } else if (this.activeOverlay()) {
      this.activeOverlay.set(null);
    } else if (this.goalSelectorOpen() && !this.goalSaving()) {
      this.cancelGoalSelector();
    } else if (this.shotSaveMode() && !this.shotSaveSaving()) {
      this.closeShotSave();
    } else if (this.selectedOutPlayerId() && !this.substituting()) {
      this.cancelSubstitution();
    } else if (this.foulTeam() && !this.disciplineSaving()) {
      this.cancelFoul();
    } else if (this.replacingReductionId() && !this.disciplineSaving()) {
      this.cancelReplacement();
    } else if (this.benchDisciplineOpen() && !this.disciplineSaving()) {
      this.cancelBenchDiscipline();
    }
  }

  protected async abandonMatch(): Promise<void> {
    if (await this.store.deleteCurrentMatch()) {
      this.cancelSubstitution();
      this.confirmAbandon.set(false);
      await this.router.navigate(['/matches']);
    }
  }

  protected async finishMatch(): Promise<void> {
    await this.store.finishMatch();
    if (this.store.match()?.status === 'finished') {
      this.confirmFinish.set(false);
      await this.router.navigate(['/matches', this.store.match()!.id]);
    }
  }

  protected retrySync(): void {
    if (this.sync.failedCount() > 0) void this.sync.retryFailed();
    else void this.sync.syncNow();
  }

  protected formatDuration(durationMs: number): string {
    return formatGameClock(durationMs);
  }

  protected formatMatchDate(value: MatchDate): string {
    const timestamp = matchDateTimestamp(value);
    if (!timestamp) return '—';
    return new Intl.DateTimeFormat('es-ES', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(timestamp);
  }

  protected compactStatsPeriodTime(
    stats: Pick<PlayerMatchStatistics, 'firstHalfMs' | 'secondHalfMs'>,
  ): number {
    return this.store.match()?.currentPeriod === 2 ? stats.secondHalfMs : stats.firstHalfMs;
  }

  protected signed(value: number): string {
    return value > 0 ? `+${value}` : String(value);
  }

  protected timelineSymbol(type: MatchEventType, label: string): string {
    if (type === 'GOAL_FOR' || type === 'GOAL_AGAINST') return '⚽';
    if (type === 'SUBSTITUTION' || type === 'RED_CARD_REPLACEMENT') return '⇄';
    if (type === 'FOUL' || type === 'DISCIPLINE' || type === 'BENCH_DISCIPLINE') {
      if (label.includes('Roja')) return '🟥';
      if (label.includes('Amarilla')) return '🟨';
      return '⚠';
    }
    return '•';
  }

  protected timelineKind(type: MatchEventType): string {
    if (type === 'GOAL_FOR' || type === 'GOAL_AGAINST') return 'goal';
    if (type === 'SUBSTITUTION' || type === 'RED_CARD_REPLACEMENT') return 'change';
    if (type === 'FOUL' || type === 'DISCIPLINE' || type === 'BENCH_DISCIPLINE')
      return 'discipline';
    return 'system';
  }

  protected playerYellowCards(playerId: string): number {
    return this.store.disciplinaryState().players[playerId]?.yellowCards ?? 0;
  }

  protected staffRoleLabel(role: StaffRole): string {
    return this.staffRoles.find((option) => option.value === role)?.label ?? 'Staff';
  }

  private cancelFoulAfterSave(): void {
    this.foulTeam.set(null);
    this.foulMode.set('foul');
    this.selectedFoulPlayerId.set(null);
    this.resetOpponentSelection();
  }

  private resetOpponentSelection(): void {
    this.pendingOpponentAction.set(null);
    this.selectedOpponentNumber.set(null);
    this.opponentNumberInput.set('');
  }

  private resetBenchDiscipline(): void {
    this.benchDisciplineTeam.set('home');
    this.benchMemberKind.set('player');
    this.selectedBenchPlayerId.set(null);
    this.selectedBenchOpponentNumber.set(null);
    this.benchOpponentNumberInput.set('');
    this.benchStaffRole.set('headCoach');
    this.benchStaffName.set('');
    this.benchDisciplineAction.set('yellow');
    this.benchDisciplineReason.set('protest');
  }

  private showActionFeedback(message: string): void {
    this.notifications.success(message, {
      duration: 2_600,
      action: {
        label: 'Deshacer',
        run: () => this.undoLastAction(),
        disabled: () => !this.store.canUndo(),
      },
    });
  }

  private runAfterClockStopped(
    type: MatchEventType,
    action: () => void | Promise<void>,
  ): void | Promise<void> {
    if (!shouldAutoStopClock(type) || !this.store.clockRunning()) return action();
    return this.stopClockThen(action);
  }

  private async stopClockThen(action: () => void | Promise<void>): Promise<void> {
    await this.store.stopClock();
    if (!this.store.clockRunning()) await action();
  }

  protected lineupPlayers(playerIds: readonly string[]): string {
    const playersById = new Map(this.store.players().map((player) => [player.id, player]));
    return playerIds
      .map((playerId) => playersById.get(playerId))
      .filter((player) => player !== undefined)
      .map((player) => `#${player.number} ${player.name}`)
      .join(' · ');
  }
}
