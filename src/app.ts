import {
    buildExtraSetId,
    formatWeight,
    type TrainingMax,
    type WeightUnit,
    type WorkoutProgram,
} from "./core.js";
import {
    calculateBarbellPlates,
    computeNextTickDelay,
    computeTimerState,
    formatDuration,
    formatRepTarget,
    formatSessionDuration,
    formatSetSummary,
    formatShortCompletedDate,
    getDefaultSetValues,
    getExerciseTopE1rm,
    getExtraSetCount,
    getSessionPlan,
    groupProgramDays,
    matchesProgram,
    MAX_EXTRA_SETS_PER_EXERCISE,
    pickDayInCycle,
    resolveCycleStatus,
    type CycleStatus,
    type GroupedProgramDays,
} from "./session.js";
import { recommendSet, type Recommendation } from "./strength.js";
import {
    clearCycleProgress,
    CYCLE_PROGRESS_KEY,
    getBrowserCookieStore,
    getBrowserStorage,
    loadCachedProgram,
    loadCycleProgress,
    loadRestSeconds,
    loadStoredLog,
    MAX_BACKUP_IMPORT_BYTES,
    MAX_REST_SECONDS,
    MIN_REST_SECONDS,
    parseBackupImport,
    resolveBootData,
    REST_PREF_KEY,
    saveCachedProgram,
    saveCycleProgress,
    saveRestSeconds,
    saveStoredLog,
    STORAGE_KEY,
    type CookieStoreLike,
    type CycleProgress,
    type FetchOutcome,
    type StorageLike,
} from "./storage.js";
import {
    buildExerciseKeySet,
    displayWeight,
    exerciseKey,
    getPriorWorkingSets,
    getTodayWorkingSets,
    mergeWorkoutHistory,
    planDay,
    readPerformance,
    weightUnit,
    type ActiveWorkout,
    type DraftValues,
    type LoggedSet,
    type PlannedExercise,
    type PlannedSet,
    type WorkoutLog,
} from "./workout-log.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const FETCH_TIMEOUT_MS = 8000;
const DRAFT_SAVE_DEBOUNCE_MS = 300;
const EXPORT_URL_REVOKE_MS = 60000;
const REST_PRESETS = [60, 90, 120, 180] as const;

type CommitStatus = "saved" | "memory_only" | "conflict" | "aborted";

type SvgShape =
    | { tag: "path"; d: string }
    | { tag: "circle"; cx: string; cy: string; r: string };

const ICON_SHAPES = new Map<string, readonly SvgShape[]>([
    ["lift", [{ tag: "path", d: "M7 7v10m10-10v10M4 9v6m16-6v6M7 12h10M2 12h2m16 0h2" }]],
    ["history", [{ tag: "path", d: "M3 12a9 9 0 1 1 2.64 6.36M3 12V5m0 7h7m2-5v5l3 2" }]],
    ["layers", [{ tag: "path", d: "m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" }]],
    ["arrow", [{ tag: "path", d: "M4 12h15m-6-6 6 6-6 6" }]],
    ["left", [{ tag: "path", d: "m15 18-6-6 6-6" }]],
    ["right", [{ tag: "path", d: "m9 18 6-6-6-6" }]],
    ["down", [{ tag: "path", d: "m6 9 6 6 6-6" }]],
    ["check", [{ tag: "path", d: "m5 12 4 4L19 6" }]],
    ["spark", [{ tag: "path", d: "M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10ZM20 2v4m-2-2h4" }]],
    ["clock", [{ tag: "circle", cx: "12", cy: "12", r: "9" }, { tag: "path", d: "M12 7v5l3 2" }]],
    ["rest", [{ tag: "path", d: "M9 2h6m-3 0v4m6 0 2 2" }, { tag: "circle", cx: "12", cy: "14", r: "7" }, { tag: "path", d: "M12 10v4" }]],
    ["download", [{ tag: "path", d: "M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" }]],
    ["upload", [{ tag: "path", d: "M12 15V3m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" }]],
    ["trash", [{ tag: "path", d: "M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" }]],
    ["plus", [{ tag: "path", d: "M12 5v14M5 12h14" }]],
    ["x", [{ tag: "path", d: "M18 6 6 18M6 6l12 12" }]],
]);

function icon(name: string, extraClass = ""): HTMLSpanElement {
    const span = node("span", extraClass ? `icon ${extraClass}` : "icon");
    span.setAttribute("aria-hidden", "true");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const shapes = ICON_SHAPES.get(name) ?? [];
    for (const shape of shapes) {
        const el = document.createElementNS(SVG_NS, shape.tag);
        if (shape.tag === "path") {
            el.setAttribute("d", shape.d);
        } else {
            el.setAttribute("cx", shape.cx);
            el.setAttribute("cy", shape.cy);
            el.setAttribute("r", shape.r);
        }
        svg.append(el);
    }
    span.append(svg);
    return span;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", content?: string): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
}

function button(label: string, className: string, action: () => void, iconName?: string): HTMLButtonElement {
    const element = node("button", className, label);
    element.type = "button";
    element.addEventListener("click", action);
    if (iconName) element.append(icon(iconName));
    return element;
}

async function loadJson(path: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<unknown> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(path, { signal: controller.signal });
        if (!response.ok) {
            throw new Error(`Could not load ${path} (HTTP ${response.status}).`);
        }
        try {
            return await response.json() as unknown;
        } catch {
            throw new Error(`Received invalid workout data from ${path}.`);
        }
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
            throw new Error(`Timed out loading ${path}. Check your connection and retry.`);
        }
        throw error instanceof Error ? error : new Error(`Could not load ${path}.`);
    } finally {
        window.clearTimeout(timer);
    }
}

function pageHeader(title: string, subtitle: string): HTMLElement {
    const header = node("header", "page-header");
    header.append(node("h1", "", title), node("p", "", subtitle));
    return header;
}

type View = "workout" | "history" | "program";

function isView(value: string | undefined): value is View {
    return value === "workout" || value === "history" || value === "program";
}

class FitnessTracker {
    private readonly screen: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly storage: StorageLike | null;
    private readonly cookies: CookieStoreLike | null;
    private storedLog: string | null;
    private log: WorkoutLog;
    private cycleProgress: CycleProgress | null;
    private readonly program: WorkoutProgram;
    private readonly groupedDays: GroupedProgramDays;
    private readonly trainingMaxes: TrainingMax[];
    private readonly plans: PlannedExercise[][];
    private readonly bodyweightExerciseKeys: ReadonlySet<string>;
    private readonly explicitUnits: ReadonlyMap<string, WeightUnit>;
    private view: View = "workout";
    private dayIndex: number;
    private restSeconds: number;
    private restControlsOpen = false;
    private sessionConfirm: "finish" | "cancel" | null = null;
    private pendingDeleteId: string | null = null;
    private readonly openHistoryIds = new Set<string>();
    private readonly editingSetIds = new Set<string>();
    private readonly navHandlers: Array<[HTMLButtonElement, () => void]> = [];
    private noticeTimeout: number | undefined;
    private noticeFrame: number | undefined;
    private timerHandle: number | undefined;
    private draftSaveTimer: number | undefined;
    private draftDirty = false;
    private restNotifiedAt = 0;
    private elapsed: HTMLElement | null = null;
    private elapsedTile: HTMLElement | null = null;
    private rest: HTMLElement | null = null;
    private restTile: HTMLButtonElement | null = null;
    private restLabel: HTMLElement | null = null;
    private restControlsEl: HTMLElement | null = null;
    private restMinusBtn: HTMLButtonElement | null = null;
    private restPlusBtn: HTMLButtonElement | null = null;
    private restPresetBtns: Array<{ seconds: number; button: HTMLButtonElement }> = [];

    private readonly handleStorageEvent: (event: StorageEvent) => void;
    private readonly handleVisibilityChange: () => void;
    private readonly handlePageHide: () => void;
    private readonly handleResume: () => void;

    constructor(
        screen: HTMLElement,
        notice: HTMLElement,
        program: WorkoutProgram,
        trainingMaxes: TrainingMax[],
        bootNotice?: string,
    ) {
        this.screen = screen;
        this.notice = notice;
        this.storage = getBrowserStorage();
        this.cookies = getBrowserCookieStore();
        const loaded = loadStoredLog(this.storage);
        this.storedLog = loaded.raw;
        this.log = loaded.log;
        this.cycleProgress = loadCycleProgress(this.storage, this.cookies);
        this.restSeconds = loadRestSeconds(this.storage);
        this.program = program;
        this.groupedDays = groupProgramDays(program.days);
        this.trainingMaxes = trainingMaxes;
        const maxes = new Map(trainingMaxes.map(max => [exerciseKey(max.exerciseName), max.weight]));
        this.plans = program.days.map((day, index) => planDay(day, index, maxes));

        const bwKeys = new Set<string>();
        for (const plan of this.plans) {
            for (const ex of plan) {
                if (ex.sets.length > 0 && ex.sets.every(set => set.bodyweight)) {
                    bwKeys.add(exerciseKey(ex.name));
                }
            }
        }
        this.bodyweightExerciseKeys = bwKeys;

        const units = new Map<string, WeightUnit>();
        for (const day of program.days) {
            for (const ex of day.workouts) {
                if (ex.unit) units.set(exerciseKey(ex.exerciseName), ex.unit);
            }
        }
        this.explicitUnits = units;

        const active = this.log.active;
        const cycleStatus = this.getCycleStatus();
        if (cycleStatus.shouldPersist && cycleStatus.lastCompleted) {
            this.persistCycleProgress({
                program: program.title,
                dayIndex: cycleStatus.lastCompleted.dayIndex,
                dayName: cycleStatus.lastCompleted.dayName,
                completedAt: cycleStatus.lastCompleted.completedAt,
            });
        } else if (this.cycleProgress) {
            // Keep cookie and localStorage mirrored when one was restored from the other.
            saveCycleProgress(this.storage, this.cookies, this.cycleProgress);
        }
        this.dayIndex = active && this.plans[active.dayIndex] ? active.dayIndex : cycleStatus.nextDayIndex;
        this.reconcileRestNotification(active);

        document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach(control => {
            const onClick = () => {
                const nextView = control.dataset.view;
                if (!isView(nextView)) return;
                this.flushDraftSave();
                this.view = nextView;
                this.sessionConfirm = null;
                this.pendingDeleteId = null;
                this.render();
                this.scrollToTop();
                this.focusHeading();
            };
            control.addEventListener("click", onClick);
            this.navHandlers.push([control, onClick]);
        });

        this.handleStorageEvent = (event: StorageEvent) => {
            if (event.key === STORAGE_KEY || event.key === null) {
                this.syncFromStorage();
            }
            if (event.key === REST_PREF_KEY || event.key === null) {
                this.syncRestPreference();
            }
            if (event.key === CYCLE_PROGRESS_KEY || event.key === null) {
                this.syncCycleProgress();
            }
        };
        this.handleVisibilityChange = () => {
            if (document.visibilityState === "hidden") {
                this.flushDraftSave();
                this.stopTimer();
            } else {
                this.syncFromStorage();
                this.syncRestPreference();
                this.syncCycleProgress();
                this.updateTimers();
                this.scheduleNextTick();
            }
        };
        this.handlePageHide = () => {
            this.flushDraftSave();
            this.stopTimer();
        };
        this.handleResume = () => {
            this.syncFromStorage();
            this.syncRestPreference();
            this.syncCycleProgress();
            this.updateTimers();
            this.scheduleNextTick();
        };

        window.addEventListener("storage", this.handleStorageEvent);
        document.addEventListener("visibilitychange", this.handleVisibilityChange);
        window.addEventListener("pagehide", this.handlePageHide);
        window.addEventListener("pageshow", this.handleResume);
        window.addEventListener("focus", this.handleResume);

        this.render();
        if (loaded.status === "corrupted") {
            this.announce(loaded.backedUp
                ? "Saved workout log was corrupted. A raw backup was preserved before resetting."
                : "Saved workout log was corrupted and could not be parsed.");
        } else if (bootNotice) {
            this.announce(bootNotice);
        }
    }

    public destroy(): void {
        this.flushDraftSave();
        this.stopTimer();
        window.clearTimeout(this.noticeTimeout);
        if (this.noticeFrame !== undefined) {
            window.cancelAnimationFrame(this.noticeFrame);
            this.noticeFrame = undefined;
        }
        for (const [control, handler] of this.navHandlers) {
            control.removeEventListener("click", handler);
        }
        this.navHandlers.length = 0;
        window.removeEventListener("storage", this.handleStorageEvent);
        document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        window.removeEventListener("pagehide", this.handlePageHide);
        window.removeEventListener("pageshow", this.handleResume);
        window.removeEventListener("focus", this.handleResume);
    }

    private getLastLoggedAt(session: ActiveWorkout): number {
        let latest = 0;
        for (const set of session.sets) {
            if (set.loggedAt > latest) latest = set.loggedAt;
        }
        return latest;
    }

    private reconcileRestNotification(session: ActiveWorkout | null): void {
        if (!session) {
            this.restNotifiedAt = 0;
            return;
        }
        const lastSetTime = this.getLastLoggedAt(session);
        if (lastSetTime <= 0) {
            this.restNotifiedAt = 0;
            return;
        }
        const state = computeTimerState(session.startedAt, lastSetTime, this.restSeconds, Date.now());
        this.restNotifiedAt = state.isRestReady ? lastSetTime : 0;
    }

    private commitLog(nextLog: WorkoutLog, successMessage?: string, allowMemoryFallback = true): CommitStatus {
        window.clearTimeout(this.draftSaveTimer);
        this.draftDirty = false;
        const result = saveStoredLog(this.storage, nextLog, this.storedLog);
        if (result.ok) {
            this.log = nextLog;
            this.storedLog = result.raw;
            if (successMessage) this.announce(successMessage);
            return "saved";
        }
        if (result.reason === "conflict") {
            const corrupted = this.syncFromStorage();
            if (!corrupted) {
                this.announce("This workout changed in another tab. Review the latest log and retry your edit.");
            }
            return "conflict";
        }
        if (result.reason === "quota") {
            this.announce("Device storage is full. Export a backup in History and remove old sessions.");
        } else {
            this.announce("Device storage is unavailable. Changes may be lost when you close this page.");
        }
        if (!allowMemoryFallback) return "aborted";
        this.log = nextLog;
        return "memory_only";
    }

    private scheduleDraftSave(): void {
        this.draftDirty = true;
        window.clearTimeout(this.draftSaveTimer);
        this.draftSaveTimer = window.setTimeout(() => this.flushDraftSave(), DRAFT_SAVE_DEBOUNCE_MS);
    }

    private flushDraftSave(): void {
        window.clearTimeout(this.draftSaveTimer);
        if (!this.draftDirty) return;
        this.draftDirty = false;
        const result = saveStoredLog(this.storage, this.log, this.storedLog);
        if (result.ok) {
            this.storedLog = result.raw;
            return;
        }
        if (result.reason === "conflict") {
            const corrupted = this.syncFromStorage();
            if (!corrupted) {
                this.announce("This workout changed in another tab. Your draft was refreshed from storage.");
            }
        } else if (result.reason === "quota") {
            this.announce("Device storage is full. Export a backup in History to free space.");
        }
    }

    private syncFromStorage(): boolean {
        const loaded = loadStoredLog(this.storage);
        if (loaded.status === "unavailable") return false;
        if (loaded.raw === this.storedLog) return false;

        const prevActiveId = this.log.active?.id ?? null;
        window.clearTimeout(this.draftSaveTimer);
        this.draftDirty = false;
        this.storedLog = loaded.raw;
        this.log = loaded.log;
        this.sessionConfirm = null;
        this.pendingDeleteId = null;

        const nextActiveId = this.log.active?.id ?? null;
        if (prevActiveId !== nextActiveId) {
            this.editingSetIds.clear();
            this.reconcileRestNotification(this.log.active);
        } else if (this.log.active) {
            const validIds = new Set(this.log.active.sets.map(set => set.setId));
            for (const id of [...this.editingSetIds]) {
                if (!validIds.has(id)) this.editingSetIds.delete(id);
            }
            const last = this.getLastLoggedAt(this.log.active);
            if (last !== this.restNotifiedAt) {
                this.reconcileRestNotification(this.log.active);
            }
        }

        if (this.log.active && this.plans[this.log.active.dayIndex]) {
            this.dayIndex = this.log.active.dayIndex;
        }
        this.render();
        if (loaded.status === "corrupted") {
            this.announce(loaded.backedUp
                ? "Saved workout log was corrupted. A raw backup was preserved before resetting."
                : "Saved workout log was corrupted and could not be parsed.");
            return true;
        }
        return false;
    }

    private syncRestPreference(): void {
        const nextSeconds = loadRestSeconds(this.storage);
        if (nextSeconds === this.restSeconds) return;
        this.restSeconds = nextSeconds;
        this.reconcileRestNotification(this.log.active);
        this.syncRestControlsUi();
        this.updateTimers();
        this.scheduleNextTick();
    }

    private getCycleStatus(): CycleStatus {
        return resolveCycleStatus(this.program, this.log.history, this.cycleProgress);
    }

    private persistCycleProgress(progress: CycleProgress): void {
        this.cycleProgress = progress;
        saveCycleProgress(this.storage, this.cookies, progress);
    }

    private syncCycleProgress(): void {
        const next = loadCycleProgress(this.storage, this.cookies);
        const same = next?.program === this.cycleProgress?.program
            && next?.dayIndex === this.cycleProgress?.dayIndex
            && next?.dayName === this.cycleProgress?.dayName
            && next?.completedAt === this.cycleProgress?.completedAt;
        if (same) return;
        this.cycleProgress = next;
        if (!this.log.active) {
            this.render();
        }
    }

    private markDayCompleted(dayIndex: number): void {
        if (this.log.active) return;
        const day = this.program.days[dayIndex];
        if (!day) return;
        const progress: CycleProgress = {
            program: this.program.title,
            dayIndex,
            dayName: day.name,
            completedAt: Date.now(),
        };
        this.persistCycleProgress(progress);
        const nextIndex = (dayIndex + 1) % this.program.days.length;
        const nextDay = this.program.days[nextIndex];
        this.dayIndex = nextIndex;
        this.render();
        this.screen.querySelector<HTMLButtonElement>(".cycle-day-option[aria-pressed='true']")?.focus({ preventScroll: true });
        this.announce(nextDay
            ? `Marked ${day.name} done · Up next: ${nextDay.name}.`
            : `Marked ${day.name} done.`);
    }

    private announce(message: string): void {
        window.clearTimeout(this.noticeTimeout);
        if (this.noticeFrame !== undefined) {
            window.cancelAnimationFrame(this.noticeFrame);
            this.noticeFrame = undefined;
        }
        this.notice.textContent = "";
        this.noticeFrame = window.requestAnimationFrame(() => {
            this.noticeFrame = undefined;
            this.notice.textContent = message;
            this.notice.classList.add("is-visible");
        });
        this.noticeTimeout = window.setTimeout(() => {
            this.notice.classList.remove("is-visible");
            this.noticeTimeout = window.setTimeout(() => {
                if (!this.notice.classList.contains("is-visible")) this.notice.textContent = "";
            }, 220);
        }, 4200);
    }

    private scrollToTop(): void {
        window.scrollTo(0, 0);
    }

    private focusHeading(): void {
        this.screen.querySelector<HTMLElement>("h1")?.focus();
    }

    private stopTimer(): void {
        window.clearTimeout(this.timerHandle);
        this.timerHandle = undefined;
    }

    private scheduleNextTick(): void {
        this.stopTimer();
        const session = this.log.active;
        if (!session || this.view !== "workout" || !this.elapsed || !this.rest || document.visibilityState !== "visible") {
            return;
        }
        const last = this.getLastLoggedAt(session);
        const delay = computeNextTickDelay(session.startedAt, Date.now(), last);
        this.timerHandle = window.setTimeout(() => {
            this.updateTimers();
            this.scheduleNextTick();
        }, delay);
    }

    private syncRestControlsUi(): void {
        if (this.restLabel) {
            this.restLabel.textContent = `Rest · ${formatDuration(this.restSeconds)}`;
        }
        if (this.restTile) {
            this.restTile.setAttribute("aria-expanded", String(this.restControlsOpen));
        }
        if (this.restControlsEl) {
            this.restControlsEl.hidden = !this.restControlsOpen;
        }
        if (this.restMinusBtn) {
            this.restMinusBtn.disabled = this.restSeconds <= MIN_REST_SECONDS;
        }
        if (this.restPlusBtn) {
            this.restPlusBtn.disabled = this.restSeconds >= MAX_REST_SECONDS;
        }
        for (const entry of this.restPresetBtns) {
            entry.button.setAttribute("aria-pressed", String(this.restSeconds === entry.seconds));
        }
    }

    private render(): void {
        this.stopTimer();
        this.elapsed = null;
        this.elapsedTile = null;
        this.rest = null;
        this.restTile = null;
        this.restLabel = null;
        this.restControlsEl = null;
        this.restMinusBtn = null;
        this.restPlusBtn = null;
        this.restPresetBtns = [];
        document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach(control => {
            if (control.dataset.view === this.view) control.setAttribute("aria-current", "page");
            else control.removeAttribute("aria-current");
        });
        if (this.view === "history") this.renderHistory();
        else if (this.view === "program") this.renderProgram();
        else if (this.log.active && matchesProgram(this.log.active, this.program, this.plans)) this.renderLogger(this.log.active);
        else this.renderDashboard();
        this.screen.querySelector("h1")?.setAttribute("tabindex", "-1");
        this.updateTimers();
        this.scheduleNextTick();
    }

    private renderDashboard(): void {
        this.screen.replaceChildren(pageHeader("Workouts", "Your strength training log"));
        if (this.log.active) {
            const active = this.log.active;
            const unresolved = node("section", "card recovery");
            unresolved.append(
                node("h2", "", "Saved workout from a previous program"),
                node("p", "", `${active.name} (${active.sets.length} ${active.sets.length === 1 ? "set" : "sets"} logged) no longer matches ${this.program.title}.`),
            );
            const actions = node("div", "inline-actions");
            if (active.sets.length > 0) {
                actions.append(button("Save to History", "primary", () => this.completeWorkout(true)));
            }
            actions.append(button("Discard workout", "outline danger", () => this.completeWorkout(false)));
            unresolved.append(actions);
            this.screen.append(unresolved);
            return;
        }

        const plan = this.plans[this.dayIndex];
        const day = this.program.days[this.dayIndex];
        if (!plan || !day) return;

        const cycleStatus = this.getCycleStatus();
        const isUpNext = cycleStatus.lastCompleted !== null && this.dayIndex === cycleStatus.nextDayIndex;
        const isLastDone = cycleStatus.lastCompleted?.dayIndex === this.dayIndex;

        const layout = node("div", "workspace-grid dashboard-grid");
        const main = node("div", "stack");
        const exerciseCount = plan.filter(exercise => exercise.sets.length).length;
        const setCount = plan.reduce((sum, exercise) => sum + exercise.sets.length, 0);
        const hero = node("section", "workout-hero");
        const heroContent = node("div", "hero-content");
        const heroHead = node("div", "hero-head");
        heroHead.append(node("h2", "", day.name));
        if (isUpNext) {
            heroHead.append(node("span", "hero-badge is-next", "Up next"));
        } else if (isLastDone) {
            heroHead.append(node("span", "hero-badge is-last", "Last done"));
        }
        const start = button("Start workout", "primary start-button", () => this.startWorkout(), "arrow");
        start.disabled = setCount === 0;
        heroContent.append(
            heroHead,
            node("p", "hero-meta", `${this.program.title} · ${exerciseCount} exercises · ${setCount} sets`),
        );
        if (cycleStatus.lastCompleted) {
            const when = formatShortCompletedDate(cycleStatus.lastCompleted.completedAt);
            const lastText = when
                ? `Last completed: ${cycleStatus.lastCompleted.dayName} · ${when}`
                : `Last completed: ${cycleStatus.lastCompleted.dayName}`;
            heroContent.append(node("p", "hero-last", lastText));
        }
        if (this.program.days.length > 1) {
            const progressWrap = node("div", "hero-progress");
            const progressMeta = node("div", "hero-progress-meta");
            progressMeta.append(
                node("span", "", `Day ${this.dayIndex + 1} of ${this.program.days.length}`),
                node("span", "", `${Math.round(((this.dayIndex + 1) / this.program.days.length) * 100)}%`),
            );
            const progressBar = node("progress", "hero-progress-bar");
            progressBar.value = this.dayIndex + 1;
            progressBar.max = this.program.days.length;
            progressBar.setAttribute("aria-label", `Program day ${this.dayIndex + 1} of ${this.program.days.length}`);
            progressWrap.append(progressMeta, progressBar);
            heroContent.append(progressWrap);
        }
        heroContent.append(start);
        hero.append(heroContent);
        main.append(hero, this.exercisePreview(plan));
        layout.append(main, this.dayPicker());
        this.screen.append(layout);
    }

    private exercisePreview(plan: readonly PlannedExercise[], subtitle?: string): HTMLElement {
        const card = node("section", "card");
        if (subtitle) {
            const headingRow = node("div", "card-heading-row");
            headingRow.append(node("h2", "card-heading", "Exercises"), node("span", "card-heading-meta", subtitle));
            card.append(headingRow);
        } else {
            card.append(node("h2", "card-heading", "Exercises"));
        }
        for (const [index, exercise] of plan.entries()) {
            const row = node("div", "list-row");
            const position = node("span", "list-number", String(index + 1).padStart(2, "0"));
            const label = node("div", "list-copy");
            const work = exercise.sets.filter(set => set.phase !== "Warm-up");
            const repCounts = work.map(set => set.reps);
            const low = repCounts.length ? Math.min(...repCounts) : 0;
            const high = work.length ? Math.max(...work.map(set => set.maxReps ?? set.reps)) : 0;
            const hasAmrap = work.some(set => set.isAmrap);
            label.append(
                node("strong", "", exercise.name),
                node("span", "", work.length
                    ? `${work.length} working ${work.length === 1 ? "set" : "sets"} · ${low === high ? low : `${low}–${high}`}${hasAmrap ? "+" : ""} reps`
                    : `${exercise.sets.length} planned sets`),
            );
            row.append(position, label, node("span", "list-hint", `${exercise.sets.length} sets`));
            card.append(row);
        }
        return card;
    }

    private dayPicker(): HTMLElement {
        const cycleStatus = this.getCycleStatus();
        const hasLast = cycleStatus.lastCompleted !== null;
        const picker = node("section", "card sidebar-card cycle-picker");

        const head = node("div", "cycle-picker-head");
        head.append(node("h2", "card-heading", this.groupedDays.grouped ? "Program cycle" : "Program days"));
        if (hasLast && this.dayIndex !== cycleStatus.nextDayIndex) {
            const jump = button("Up next", "cycle-jump", () => {
                this.dayIndex = cycleStatus.nextDayIndex;
                this.render();
                this.screen.querySelector<HTMLButtonElement>(".cycle-day-option[aria-pressed='true']")?.focus({ preventScroll: true });
            }, "arrow");
            jump.setAttribute("aria-label", `Jump to up next: ${cycleStatus.nextDayName}`);
            head.append(jump);
        }
        picker.append(head);

        const tracker = node("div", "cycle-tracker");
        if (cycleStatus.lastCompleted) {
            const when = formatShortCompletedDate(cycleStatus.lastCompleted.completedAt);
            const lastRow = node("div", "cycle-tracker-row");
            lastRow.append(
                node("span", "cycle-tracker-label", "Last"),
                node("strong", "cycle-tracker-value", cycleStatus.lastCompleted.dayName),
            );
            if (when) lastRow.append(node("span", "cycle-tracker-date", when));

            const nextRow = node("div", "cycle-tracker-row is-next");
            nextRow.append(
                node("span", "cycle-tracker-label", "Next"),
                node("strong", "cycle-tracker-value", cycleStatus.nextDayName),
            );
            tracker.append(lastRow, nextRow);
        } else {
            tracker.append(node("p", "cycle-tracker-empty", "Finish a workout or mark a day done to track your next cycle."));
        }
        picker.append(tracker);

        const activeGroupIndex = Math.max(
            0,
            this.groupedDays.groups.findIndex(group => group.days.some(day => day.index === this.dayIndex)),
        );
        const activeGroup = this.groupedDays.groups[activeGroupIndex] ?? this.groupedDays.groups[0];

        if (this.groupedDays.grouped) {
            const tabs = node("div", "cycle-tabs");
            tabs.setAttribute("role", "group");
            tabs.setAttribute("aria-label", "Select cycle");
            this.groupedDays.groups.forEach((group, groupIndex) => {
                const isSelected = groupIndex === activeGroupIndex;
                const containsNext = hasLast && group.days.some(day => day.index === cycleStatus.nextDayIndex);
                const tab = node("button", `cycle-tab${containsNext ? " has-next" : ""}`);
                tab.type = "button";
                tab.dataset.cycleIndex = String(groupIndex);
                tab.setAttribute("aria-pressed", String(isSelected));
                tab.append(node("span", "cycle-tab-label", group.label));
                if (containsNext) {
                    const dot = node("span", "cycle-tab-dot");
                    dot.setAttribute("aria-hidden", "true");
                    tab.append(dot, node("span", "sr-only", " (up next)"));
                }
                tab.addEventListener("click", () => {
                    this.dayIndex = pickDayInCycle(
                        this.groupedDays.groups,
                        groupIndex,
                        this.dayIndex,
                        hasLast ? cycleStatus.nextDayIndex : null,
                    );
                    this.render();
                    this.screen.querySelector<HTMLButtonElement>(`.cycle-tab[data-cycle-index='${groupIndex}']`)?.focus({ preventScroll: true });
                });
                tabs.append(tab);
            });
            picker.append(tabs);
        }

        const dayList = node("div", `cycle-days${this.groupedDays.grouped ? "" : " is-flat"}`);
        dayList.setAttribute("role", "group");
        dayList.setAttribute("aria-label", activeGroup ? `${activeGroup.label} workouts` : "Program workouts");
        for (const day of activeGroup?.days ?? []) {
            const plan = this.plans[day.index] ?? [];
            const exerciseCount = plan.filter(exercise => exercise.sets.length > 0).length;
            const setCount = plan.reduce((sum, exercise) => sum + exercise.sets.length, 0);
            const isSelected = day.index === this.dayIndex;
            const isUpNext = hasLast && day.index === cycleStatus.nextDayIndex;
            const isLast = cycleStatus.lastCompleted?.dayIndex === day.index;

            const item = node("button", "cycle-day-option");
            item.type = "button";
            item.dataset.dayIndex = String(day.index);
            item.setAttribute("aria-pressed", String(isSelected));

            const copy = node("span", "cycle-day-copy");
            copy.append(
                node("strong", "cycle-day-name", day.shortName),
                node("span", "cycle-day-meta", `${exerciseCount} exercises · ${setCount} sets`),
            );

            const trail = node("span", "cycle-day-trail");
            if (isUpNext) {
                trail.append(node("span", "cycle-badge is-next", "Up next"));
            } else if (isLast) {
                trail.append(node("span", "cycle-badge is-last", "Last"));
            }
            trail.append(icon("right"));

            item.append(copy, trail);
            item.addEventListener("click", () => {
                this.dayIndex = day.index;
                this.render();
                this.screen.querySelector<HTMLButtonElement>(`.cycle-day-option[data-day-index='${day.index}']`)?.focus({ preventScroll: true });
            });
            dayList.append(item);
        }
        picker.append(dayList);

        if (!this.log.active) {
            const currentDay = this.program.days[this.dayIndex];
            if (currentDay) {
                const footer = node("div", "cycle-picker-footer");
                if (cycleStatus.lastCompleted?.dayIndex === this.dayIndex) {
                    const doneNote = node("span", "cycle-done-note");
                    doneNote.append(icon("check"), document.createTextNode("Marked as last completed"));
                    footer.append(doneNote);
                } else {
                    const markBtn = button("Mark as last done", "outline compact-btn cycle-mark-btn", () => {
                        this.markDayCompleted(this.dayIndex);
                    }, "check");
                    markBtn.setAttribute("aria-label", `Mark ${currentDay.name} as last completed workout`);
                    footer.append(markBtn);
                }
                picker.append(footer);
            }
        }

        return picker;
    }

    private startWorkout(): void {
        if (this.log.active) return;
        const day = this.program.days[this.dayIndex];
        const plan = this.plans[this.dayIndex];
        const first = plan?.findIndex(exercise => exercise.sets.length > 0) ?? -1;
        if (!day || first === -1) return;
        const nextActive: ActiveWorkout = {
            id: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
            dayIndex: this.dayIndex,
            name: day.name,
            program: this.program.title,
            startedAt: Date.now(),
            finishedAt: null,
            exerciseIndex: first,
            sets: [],
            drafts: {},
        };
        const status = this.commitLog({ ...this.log, active: nextActive });
        if (status === "conflict" || status === "aborted") return;
        this.editingSetIds.clear();
        this.sessionConfirm = null;
        this.restControlsOpen = false;
        this.restNotifiedAt = 0;
        this.render();
        this.scrollToTop();
        this.focusHeading();
    }

    private requestFinishWorkout(): void {
        const session = this.log.active;
        if (!session) return;
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const matched = matchesProgram(session, this.program, this.plans);
        const basePlan = matched ? this.plans[session.dayIndex] : undefined;
        const plan = basePlan ? getSessionPlan(basePlan, session) : undefined;
        const total = plan?.reduce((sum, exercise) => sum + exercise.sets.length, 0) ?? 0;
        if (matched && session.sets.length > 0 && session.sets.length >= total) {
            this.completeWorkout(true);
            return;
        }
        this.sessionConfirm = this.sessionConfirm === "finish" ? null : "finish";
        this.render();
        if (this.sessionConfirm === "finish") {
            const bar = this.screen.querySelector<HTMLElement>(".confirm-bar");
            bar?.scrollIntoView({ block: "nearest" });
            bar?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
        } else {
            this.screen.querySelector<HTMLButtonElement>(".finish")?.focus({ preventScroll: true });
        }
    }

    private requestCancelWorkout(): void {
        const session = this.log.active;
        if (!session) return;
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const hasDrafts = Object.keys(session.drafts).length > 0;
        if (session.sets.length === 0 && !hasDrafts) {
            this.completeWorkout(false, "Workout canceled.");
            return;
        }
        this.sessionConfirm = this.sessionConfirm === "cancel" ? null : "cancel";
        this.render();
        if (this.sessionConfirm === "cancel") {
            const bar = this.screen.querySelector<HTMLElement>(".confirm-bar");
            bar?.scrollIntoView({ block: "nearest" });
            bar?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
        } else {
            this.screen.querySelector<HTMLButtonElement>(".cancel-workout")?.focus({ preventScroll: true });
        }
    }

    private completeWorkout(saveToHistory: boolean, discardMessage = "Workout discarded."): void {
        const session = this.log.active;
        if (!session) return;
        const matched = matchesProgram(session, this.program, this.plans);
        const shouldSave = saveToHistory && session.sets.length > 0;
        const finishedAt = Date.now();
        const nextHistory = shouldSave
            ? (() => {
                const { drafts: _drafts, exerciseIndex: _exerciseIndex, extraSets: _extraSets, ...finished } = session;
                return [{ ...finished, finishedAt }, ...this.log.history];
            })()
            : this.log.history;

        const successMessage = shouldSave ? "Workout saved to History." : discardMessage;
        const status = this.commitLog({ active: null, history: nextHistory }, successMessage);
        if (status === "conflict" || status === "aborted") return;

        this.editingSetIds.clear();
        this.sessionConfirm = null;
        this.restControlsOpen = false;
        this.restNotifiedAt = 0;
        if (shouldSave) {
            this.view = "history";
            if (matched) {
                this.persistCycleProgress({
                    program: this.program.title,
                    dayIndex: session.dayIndex,
                    dayName: session.name,
                    completedAt: finishedAt,
                });
                this.dayIndex = (session.dayIndex + 1) % this.program.days.length;
            }
        }
        this.render();
        this.scrollToTop();
        this.focusHeading();
    }

    private setRestDuration(seconds: number, trigger?: HTMLButtonElement): void {
        this.restSeconds = saveRestSeconds(this.storage, seconds);
        const session = this.log.active;
        if (session) {
            const last = this.getLastLoggedAt(session);
            if (last > 0) {
                const state = computeTimerState(session.startedAt, last, this.restSeconds, Date.now());
                if (!state.isRestReady && this.restNotifiedAt === last) {
                    this.restNotifiedAt = 0;
                }
            }
        }
        this.syncRestControlsUi();
        this.updateTimers();
        this.scheduleNextTick();
        if (trigger?.disabled) {
            this.restTile?.focus({ preventScroll: true });
        }
        this.announce(`Rest timer set to ${formatDuration(this.restSeconds)}.`);
    }

    private updateTimers(): void {
        const session = this.log.active;
        if (!session || !this.elapsed || !this.rest || !this.elapsedTile || !this.restTile) return;
        const now = Date.now();
        const last = this.getLastLoggedAt(session);
        const state = computeTimerState(session.startedAt, last, this.restSeconds, now);

        this.elapsed.textContent = state.elapsedText;
        this.elapsedTile.setAttribute("aria-label", state.elapsedAriaLabel);
        this.rest.textContent = state.restText;
        this.restTile.setAttribute("aria-label", `${state.restAriaLabel}. Tap to adjust rest duration.`);
        this.restTile.classList.toggle("is-ready", state.isRestReady);

        if (state.hasRest && state.isRestReady && last > this.restNotifiedAt) {
            this.restNotifiedAt = last;
            if (state.restOvertimeSeconds <= 300) {
                try {
                    navigator.vibrate?.(200);
                } catch {
                    // Vibration unsupported or blocked.
                }
                this.announce("Rest complete. Ready for your next set.");
            }
        }
    }

    private selectExercise(session: ActiveWorkout, index: number): void {
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const nextActive: ActiveWorkout = { ...session, exerciseIndex: index };
        const status = this.commitLog({ ...this.log, active: nextActive });
        if (status === "conflict" || status === "aborted") return;
        this.sessionConfirm = null;
        this.render();
        this.scrollToTop();
        this.focusHeading();
    }

    private addSetToExercise(session: ActiveWorkout, exerciseIndex: number): void {
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const basePlan = this.plans[session.dayIndex];
        const baseExercise = basePlan?.[exerciseIndex];
        if (!baseExercise || baseExercise.sets.length === 0) return;

        const currentExtra = getExtraSetCount(session, exerciseIndex, baseExercise.name);
        if (currentExtra >= MAX_EXTRA_SETS_PER_EXERCISE) return;
        const nextExtra = currentExtra + 1;
        const nextExtraSets: Record<string, number> = {
            ...(session.extraSets ?? {}),
            [String(exerciseIndex)]: nextExtra,
        };
        const newSetId = buildExtraSetId(session.dayIndex, exerciseIndex, nextExtra - 1);
        const newSetNumber = baseExercise.sets.length + nextExtra;
        const nextActive: ActiveWorkout = { ...session, extraSets: nextExtraSets };
        const status = this.commitLog(
            { ...this.log, active: nextActive },
            `Added Set ${newSetNumber} to ${baseExercise.name}.`,
        );
        if (status === "conflict" || status === "aborted") return;
        this.sessionConfirm = null;
        this.render();
        const input = document.getElementById(`${newSetId}-weight`);
        input?.scrollIntoView({ block: "nearest" });
        input?.focus({ preventScroll: true });
    }

    private removeExtraSetFromExercise(session: ActiveWorkout, exerciseIndex: number): void {
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const basePlan = this.plans[session.dayIndex];
        const baseExercise = basePlan?.[exerciseIndex];
        if (!baseExercise) return;

        const currentExtra = getExtraSetCount(session, exerciseIndex, baseExercise.name);
        if (currentExtra <= 0) return;
        const trailingId = buildExtraSetId(session.dayIndex, exerciseIndex, currentExtra - 1);
        if (session.sets.some(item => item.setId === trailingId)) return;

        const nextExtraSets: Record<string, number> = { ...(session.extraSets ?? {}) };
        if (currentExtra - 1 > 0) nextExtraSets[String(exerciseIndex)] = currentExtra - 1;
        else delete nextExtraSets[String(exerciseIndex)];

        const nextDrafts = { ...session.drafts };
        delete nextDrafts[trailingId];

        const { extraSets: _prevExtra, ...restSession } = session;
        const nextActive: ActiveWorkout = {
            ...restSession,
            drafts: nextDrafts,
            ...(Object.keys(nextExtraSets).length > 0 ? { extraSets: nextExtraSets } : {}),
        };
        const status = this.commitLog({ ...this.log, active: nextActive }, "Removed extra set.");
        if (status === "conflict" || status === "aborted") return;
        this.sessionConfirm = null;
        this.render();
        this.screen.querySelector<HTMLButtonElement>(".add-set-btn")?.focus({ preventScroll: true });
    }

    private renderLogger(session: ActiveWorkout): void {
        const basePlan = this.plans[session.dayIndex];
        if (!basePlan) return;
        const plan = getSessionPlan(basePlan, session);
        const index = plan[session.exerciseIndex]?.sets.length
            ? session.exerciseIndex
            : plan.findIndex(exercise => exercise.sets.length > 0);
        const exercise = plan[index];
        if (!exercise) return;

        const done = new Map(session.sets.map(set => [set.setId, set]));
        const next = exercise.sets.find(set => !done.has(set.id));
        const nextWork = exercise.sets.find(set => set.phase !== "Warm-up" && !done.has(set.id));
        const exerciseDone = exercise.sets.filter(set => done.has(set.id)).length;
        const allSets = plan.reduce((sum, item) => sum + item.sets.length, 0);
        const loggedCount = plan.reduce((sum, item) => sum + item.sets.filter(set => done.has(set.id)).length, 0);

        const header = node("header", "session-heading");
        const sessionLabel = node("div", "session-name");
        sessionLabel.append(
            node("span", "session-dot"),
            node("strong", "", session.name),
            node("span", "session-set-count", `${loggedCount}/${allSets} sets`),
        );
        const sessionActions = node("div", "session-actions");
        const cancelNeedsConfirm = session.sets.length > 0 || Object.keys(session.drafts).length > 0;
        const cancelBtn = button("Cancel", "outline danger cancel-workout", () => this.requestCancelWorkout(), "x");
        cancelBtn.setAttribute("aria-label", "Cancel workout");
        if (cancelNeedsConfirm) cancelBtn.setAttribute("aria-expanded", String(this.sessionConfirm === "cancel"));
        const finishBtn = button("Finish", "outline finish", () => this.requestFinishWorkout(), "check");
        finishBtn.setAttribute("aria-expanded", String(this.sessionConfirm === "finish"));
        sessionActions.append(cancelBtn, finishBtn);
        header.append(sessionLabel, sessionActions);
        const sessionProgress = node("progress", "session-progress");
        sessionProgress.value = loggedCount;
        sessionProgress.max = Math.max(1, allSets);
        sessionProgress.setAttribute("aria-label", `Workout progress: ${loggedCount} of ${allSets} sets logged`);
        this.screen.replaceChildren(header, sessionProgress);

        if (this.sessionConfirm === "cancel") {
            const bar = node("section", "card confirm-bar");
            bar.setAttribute("role", "region");
            bar.setAttribute("aria-label", "Cancel workout confirmation");
            const copy = loggedCount > 0
                ? `Cancel this workout? ${loggedCount} logged ${loggedCount === 1 ? "set" : "sets"} will be discarded.`
                : "Cancel this workout? Your entered drafts will be discarded.";
            const actions = node("div", "inline-actions");
            const keepGoing = () => {
                this.sessionConfirm = null;
                this.render();
                this.screen.querySelector<HTMLButtonElement>(".cancel-workout")?.focus({ preventScroll: true });
            };
            actions.append(
                button("Cancel workout", "primary", () => this.completeWorkout(false, "Workout canceled.")),
                button("Keep going", "outline", keepGoing),
            );
            bar.append(node("p", "", copy), actions);
            this.screen.append(bar);
        } else if (this.sessionConfirm === "finish") {
            const bar = node("section", "card confirm-bar");
            bar.setAttribute("role", "region");
            bar.setAttribute("aria-label", "Finish workout confirmation");
            const copy = session.sets.length === 0
                ? "No sets logged yet. Discard this workout?"
                : `${loggedCount} of ${allSets} sets logged. Save to History or discard?`;
            const actions = node("div", "inline-actions");
            const keepGoing = () => {
                this.sessionConfirm = null;
                this.render();
                this.screen.querySelector<HTMLButtonElement>(".finish")?.focus({ preventScroll: true });
            };
            if (session.sets.length > 0) {
                actions.append(
                    button("Save workout", "primary", () => this.completeWorkout(true)),
                    button("Discard", "outline danger", () => this.completeWorkout(false)),
                    button("Keep going", "outline", keepGoing),
                );
            } else {
                actions.append(
                    button("Discard workout", "primary", () => this.completeWorkout(false)),
                    button("Keep going", "outline", keepGoing),
                );
            }
            bar.append(node("p", "", copy), actions);
            this.screen.append(bar);
        }

        const layout = node("div", "workspace-grid logger-grid");
        const main = node("div", "stack");
        const timersWrap = node("div", "timers-wrap");
        const timers = node("div", "timers");

        this.elapsed = node("strong", "", "0:00");
        const elapsedCopy = node("div", "timer-copy");
        elapsedCopy.append(node("span", "timer-label", "Elapsed"), this.elapsed);
        this.elapsedTile = node("div", "timer");
        this.elapsedTile.append(icon("clock"), elapsedCopy);

        this.rest = node("strong", "", "—:—");
        this.restLabel = node("span", "timer-label", `Rest · ${formatDuration(this.restSeconds)}`);
        const restCopy = node("div", "timer-copy");
        restCopy.append(this.restLabel, this.rest);
        const restButton = node("button", "timer timer-button");
        restButton.type = "button";
        restButton.setAttribute("aria-expanded", String(this.restControlsOpen));
        restButton.setAttribute("aria-controls", "rest-controls");
        restButton.addEventListener("click", () => {
            this.flushDraftSave();
            this.restControlsOpen = !this.restControlsOpen;
            this.syncRestControlsUi();
        });
        restButton.append(icon("rest"), restCopy, icon("down", "timer-chevron"));
        this.restTile = restButton;

        timers.append(this.elapsedTile, this.restTile);
        timersWrap.append(timers);

        const controls = node("div", "rest-controls");
        controls.id = "rest-controls";
        controls.setAttribute("role", "group");
        controls.setAttribute("aria-label", "Rest timer duration");
        controls.hidden = !this.restControlsOpen;
        const minusBtn = button("-15s", "rest-chip", () => this.setRestDuration(this.restSeconds - 15, minusBtn));
        minusBtn.disabled = this.restSeconds <= MIN_REST_SECONDS;
        this.restMinusBtn = minusBtn;
        controls.append(minusBtn);
        for (const preset of REST_PRESETS) {
            const chip = button(formatDuration(preset), "rest-chip", () => this.setRestDuration(preset, chip));
            chip.setAttribute("aria-pressed", String(this.restSeconds === preset));
            this.restPresetBtns.push({ seconds: preset, button: chip });
            controls.append(chip);
        }
        const plusBtn = button("+15s", "rest-chip", () => this.setRestDuration(this.restSeconds + 15, plusBtn));
        plusBtn.disabled = this.restSeconds >= MAX_REST_SECONDS;
        this.restPlusBtn = plusBtn;
        controls.append(plusBtn);
        this.restControlsEl = controls;
        timersWrap.append(controls);

        const card = node("section", "card exercise-card");
        const title = node("div", "exercise-heading");
        const titleCopy = node("div", "exercise-title-copy");
        titleCopy.append(
            node("h1", "", exercise.name),
            node("p", "exercise-status", `Exercise ${index + 1} of ${plan.length} · ${exerciseDone} of ${exercise.sets.length} sets logged`),
        );
        const exerciseControls = node("div", "exercise-controls");
        let previousIndex = index - 1;
        while (previousIndex >= 0 && !plan[previousIndex]?.sets.length) previousIndex -= 1;
        const followingIndex = plan.findIndex((item, itemIndex) => itemIndex > index && item.sets.length > 0);
        const previousButton = button("", "icon-button", () => this.selectExercise(session, previousIndex), "left");
        const nextButton = button("", "icon-button", () => this.selectExercise(session, followingIndex), "right");
        previousButton.setAttribute("aria-label", "Previous exercise");
        nextButton.setAttribute("aria-label", "Next exercise");
        previousButton.disabled = previousIndex < 0;
        nextButton.disabled = followingIndex < 0;
        exerciseControls.append(previousButton, nextButton);
        title.append(titleCopy, exerciseControls);
        card.append(title);

        const exerciseKeys = buildExerciseKeySet(exercise.name, exercise.historyAliases);
        const current = getTodayWorkingSets(session.sets, exercise.name, exercise.unit);
        const historical = this.log.history.map(past => past.sets.filter(set => exerciseKeys.has(exerciseKey(set.exercise))));
        let activeRecommendation: Recommendation | null = null;
        if (nextWork) {
            const priorWork = getPriorWorkingSets(
                this.log.history,
                exercise.name,
                nextWork.bodyweight,
                exercise.unit,
                exercise.historyAliases,
            );
            activeRecommendation = recommendSet({ ...nextWork, now: Date.now() }, priorWork, current);
            card.append(this.recommendationCard(nextWork, activeRecommendation));
        }

        let plateHelperEl: HTMLElement | null = null;
        if (exercise.plateHelper) {
            plateHelperEl = node("section", "plate-helper");
            plateHelperEl.setAttribute("aria-label", "Barbell plate helper");
            plateHelperEl.hidden = true;
            card.append(plateHelperEl);
        }

        const editingSet = exercise.sets.find(set => done.has(set.id) && this.editingSetIds.has(set.id));
        const lastLoggedSet = [...exercise.sets].reverse().find(set => done.has(set.id));
        const plateTargetSetId = editingSet?.id ?? next?.id ?? lastLoggedSet?.id ?? null;
        let initialPlateWeight = "";
        const handleWeightPreview = plateHelperEl
            ? (rawWeight: string) => this.updatePlateHelper(plateHelperEl, rawWeight, exercise.unit)
            : undefined;

        const table = node("div", "set-table");
        const labels = node("div", "set-grid set-labels");
        const allBodyweight = exercise.sets.length > 0 && exercise.sets.every(set => set.bodyweight);
        const weightHeader = allBodyweight ? `+${exercise.unit}` : exercise.unit;
        for (const label of ["Set", "Previous", weightHeader, "Reps", "RIR", "Log"]) {
            labels.append(node("span", "", label));
        }
        table.append(labels);
        let phase: PlannedSet["phase"] | undefined;
        for (const set of exercise.sets) {
            if (phase !== set.phase) {
                phase = set.phase;
                table.append(node("div", "set-phase", phase));
            }
            let previous: LoggedSet | undefined;
            for (const past of historical) {
                previous = past.find(item => item.warmup === (set.phase === "Warm-up")
                    && (item.setId === set.id || item.number === set.number));
                if (previous) break;
            }
            const setRecommendation = set.id === nextWork?.id && activeRecommendation?.learned ? activeRecommendation : null;
            const rendered = this.renderSet(
                set,
                exercise,
                previous,
                done.get(set.id),
                session,
                set.id === next?.id,
                setRecommendation,
                handleWeightPreview,
            );
            if (set.id === plateTargetSetId) {
                initialPlateWeight = rendered.initialWeight;
            }
            table.append(rendered.row);
        }

        if (plateHelperEl) {
            this.updatePlateHelper(plateHelperEl, initialPlateWeight, exercise.unit);
        }

        const extraCount = getExtraSetCount(session, index, exercise.name);
        const trailingExtraId = extraCount > 0 ? buildExtraSetId(session.dayIndex, index, extraCount - 1) : null;
        const canRemoveTrailing = trailingExtraId !== null && !done.has(trailingExtraId);
        const setActions = node("div", "set-table-actions");
        const addSetBtn = button("Add set", "outline compact-btn add-set-btn", () => this.addSetToExercise(session, index), "plus");
        addSetBtn.disabled = extraCount >= MAX_EXTRA_SETS_PER_EXERCISE;
        addSetBtn.setAttribute("aria-label", `Add another set to ${exercise.name}`);
        setActions.append(addSetBtn);
        if (canRemoveTrailing) {
            const removeBtn = button("Remove extra", "outline danger compact-btn", () => this.removeExtraSetFromExercise(session, index), "x");
            removeBtn.setAttribute("aria-label", `Remove added set ${exercise.sets.length} from ${exercise.name}`);
            setActions.append(removeBtn);
        }

        const legend = node("p", "logger-note", "RIR = reps in reserve. Tap a logged set to edit.");
        card.append(table, setActions, legend);

        if (exerciseDone === exercise.sets.length) {
            const footer = node("div", "exercise-footer");
            const nextExercise = followingIndex >= 0 ? plan[followingIndex] : undefined;
            if (nextExercise) {
                footer.append(button(`Next: ${nextExercise.name}`, "primary next-cta", () => this.selectExercise(session, followingIndex), "arrow"));
            } else if (loggedCount >= allSets) {
                footer.append(button("Finish workout", "primary next-cta", () => this.requestFinishWorkout(), "check"));
            } else {
                const incompleteIndex = plan.findIndex(item => item.sets.some(set => !done.has(set.id)));
                const incomplete = incompleteIndex >= 0 ? plan[incompleteIndex] : undefined;
                if (incomplete) {
                    footer.append(button(`Go to ${incomplete.name}`, "primary next-cta", () => this.selectExercise(session, incompleteIndex), "arrow"));
                }
            }
            card.append(footer);
        }

        main.append(timersWrap, card);

        const queue = node("section", "card sidebar-card queue");
        queue.append(node("h2", "card-heading", "Workout exercises"));
        plan.forEach((item, itemIndex) => {
            const count = item.sets.filter(set => done.has(set.id)).length;
            const complete = item.sets.length > 0 && count === item.sets.length;
            const entry = button(item.name, `day-option${complete ? " is-complete" : ""}`, () => this.selectExercise(session, itemIndex));
            const countBadge = node("span", "queue-count");
            if (complete) countBadge.append(icon("check"));
            countBadge.append(document.createTextNode(`${count}/${item.sets.length}`));
            entry.append(countBadge);
            entry.disabled = item.sets.length === 0;
            entry.setAttribute("aria-pressed", String(index === itemIndex));
            queue.append(entry);
        });
        layout.append(main, queue);
        this.screen.append(layout);
    }

    private recommendationCard(set: PlannedSet, recommendation: Recommendation): HTMLElement {
        const card = node("section", "recommendation");
        const badge = node("div", "recommendation-icon");
        badge.append(icon("spark"));
        const copy = node("div", "recommendation-copy");
        const load = recommendation.weight === null
            ? ""
            : recommendation.weight === 0
                ? "Bodyweight · "
                : set.bodyweight
                    ? `BW + ${formatWeight(recommendation.weight)} ${set.unit ?? "lb"} × `
                    : `${formatWeight(recommendation.weight)} ${set.unit ?? "lb"} × `;
        const reps = !recommendation.learned && set.maxReps !== undefined && set.maxReps !== set.reps
            ? `${set.reps}–${set.maxReps}`
            : String(recommendation.reps);
        const amrapMark = set.isAmrap ? "+" : "";
        copy.append(
            node("p", "recommendation-label", recommendation.learned ? `Strength suggestion · Set ${set.number}` : `Program target · Set ${set.number}`),
            node("strong", "recommendation-value", `${load}${reps}${amrapMark} reps · ${recommendation.rir} RIR`),
            node("p", "recommendation-detail", recommendation.explanation),
        );
        if (recommendation.learned) {
            const sources: string[] = [];
            if (recommendation.samplesToday) sources.push(`${recommendation.samplesToday} today`);
            if (recommendation.samplesFromHistory) sources.push(`${recommendation.samplesFromHistory} from history`);
            if (sources.length) {
                copy.append(node("p", "recommendation-detail", `Working sets used · ${sources.join(" · ")}`));
            }
        }
        card.append(badge, copy);
        return card;
    }

    private updatePlateHelper(container: HTMLElement, rawWeight: string, unit: WeightUnit): void {
        const trimmed = rawWeight.trim();
        const breakdown = trimmed ? calculateBarbellPlates(Number(trimmed), unit) : null;
        if (!breakdown) {
            container.hidden = true;
            container.replaceChildren();
            return;
        }

        container.hidden = false;
        const head = node("div", "plate-helper-head");
        const label = node("span", "plate-helper-label");
        label.append(
            icon("lift"),
            node("span", "", "Plates per side"),
            node("span", "plate-helper-meta", `${formatWeight(breakdown.totalWeight)} ${unit} · ${formatWeight(breakdown.barWeight)} ${unit} bar`),
        );
        head.append(label);

        if (breakdown.status === "loaded") {
            head.append(node("strong", "plate-helper-side", `${formatWeight(breakdown.perSideWeight)} ${unit} / side`));
        }

        const children: HTMLElement[] = [head];
        if (breakdown.status === "below_bar") {
            children.push(node("p", "plate-helper-note", `Under ${formatWeight(breakdown.barWeight)} ${unit} bar weight.`));
        } else if (breakdown.status === "bar_only") {
            children.push(node("p", "plate-helper-note", `Empty ${formatWeight(breakdown.barWeight)} ${unit} bar — no plates needed.`));
        } else {
            if (breakdown.platesPerSide.length > 0) {
                const chips = node("div", "plate-chips");
                chips.setAttribute("aria-label", `Plates per side for ${formatWeight(breakdown.totalWeight)} ${unit}`);
                for (const plate of breakdown.platesPerSide) {
                    const chip = node("span", "plate-chip", formatWeight(plate));
                    chip.setAttribute("aria-label", `${formatWeight(plate)} ${unit} plate`);
                    chips.append(chip);
                }
                children.push(chips);
            }
            if (breakdown.remainderPerSide > 0) {
                const noteText = breakdown.platesPerSide.length > 0
                    ? `+${formatWeight(breakdown.remainderPerSide)} ${unit} / side left over.`
                    : `${formatWeight(breakdown.remainderPerSide)} ${unit} / side (under smallest plate).`;
                children.push(node("p", "plate-helper-note", noteText));
            }
        }
        container.replaceChildren(...children);
    }

    private beginEditSet(
        set: PlannedSet,
        session: ActiveWorkout,
        values: DraftValues,
        focusField: "weight" | "reps" | "rir" | "log",
    ): void {
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const nextActive: ActiveWorkout = {
            ...session,
            drafts: { ...session.drafts, [set.id]: { ...values } },
        };
        const status = this.commitLog(
            { ...this.log, active: nextActive },
            `Editing set ${set.number}.`,
        );
        if (status === "conflict" || status === "aborted") return;
        this.editingSetIds.add(set.id);
        this.sessionConfirm = null;
        this.render();
        const targetEl = document.getElementById(`${set.id}-${focusField}`);
        if (targetEl instanceof HTMLInputElement) {
            targetEl.focus({ preventScroll: true });
            targetEl.select();
        } else {
            targetEl?.focus({ preventScroll: true });
        }
    }

    private cancelEditSet(set: PlannedSet, session: ActiveWorkout): void {
        this.flushDraftSave();
        if (this.log.active !== session) return;
        if (set.id in session.drafts) {
            const nextDrafts = { ...session.drafts };
            delete nextDrafts[set.id];
            const status = this.commitLog(
                { ...this.log, active: { ...session, drafts: nextDrafts } },
                `Kept set ${set.number}.`,
            );
            if (status === "conflict" || status === "aborted") return;
        } else {
            this.announce(`Kept set ${set.number}.`);
        }
        this.editingSetIds.delete(set.id);
        this.render();
        document.getElementById(`${set.id}-log`)?.focus({ preventScroll: true });
    }

    private unlogSet(set: PlannedSet, session: ActiveWorkout): void {
        this.flushDraftSave();
        if (this.log.active !== session) return;
        const nextDrafts = { ...session.drafts };
        delete nextDrafts[set.id];
        const nextSets = session.sets.filter(item => item.setId !== set.id);
        const status = this.commitLog(
            { ...this.log, active: { ...session, sets: nextSets, drafts: nextDrafts } },
            `Set ${set.number} removed.`,
        );
        if (status === "conflict" || status === "aborted") return;
        this.editingSetIds.delete(set.id);
        this.sessionConfirm = null;
        this.render();
        document.getElementById(`${set.id}-log`)?.focus({ preventScroll: true });
    }

    private renderSet(
        set: PlannedSet,
        exercise: PlannedExercise,
        previous: LoggedSet | undefined,
        logged: LoggedSet | undefined,
        session: ActiveWorkout,
        isNext: boolean,
        recommendation: Recommendation | null,
        onWeightPreview?: (rawWeight: string) => void,
    ): { row: HTMLElement; initialWeight: string } {
        const isEditing = Boolean(logged) && this.editingSetIds.has(set.id);
        const isReadOnly = Boolean(logged) && !isEditing;
        const row = node("div", `set-grid set-row${isReadOnly ? " is-logged" : isNext || isEditing ? " is-next" : ""}`);
        row.setAttribute("role", "group");
        row.setAttribute("aria-label", `Set ${set.number}`);

        const number = node("span", "set-number");
        number.append(node("span", "set-prefix", "Set "), document.createTextNode(String(set.number)));
        if (isNext) number.setAttribute("aria-current", "step");

        const last = node("div", "previous-set");
        const targetCue = `${formatRepTarget(set)} reps · ${set.rir} RIR`;
        if (previous) {
            const summaryLine = node("span", "prev-summary");
            summaryLine.append(
                node("span", "prev-prefix", "Prev "),
                document.createTextNode(formatSetSummary(previous, exercise.unit, set.bodyweight)),
            );
            last.append(
                summaryLine,
                node("small", "", previous.rir === null ? "RIR —" : `${previous.rir} RIR`),
                node("small", "target-hint", `Target ${targetCue}`),
            );
        } else {
            last.append(node("span", "prev-empty", "—"), node("small", "target-hint", `Target ${targetCue}`));
        }

        const defaultValues = getDefaultSetValues(set, exercise.name, session.sets, previous, recommendation, exercise.unit);
        const savedDraft = session.drafts[set.id];
        const loggedValues: DraftValues | null = logged
            ? {
                weight: formatWeight(logged.weight),
                reps: String(logged.reps),
                rir: logged.rir === null ? "" : String(logged.rir),
            }
            : null;
        const values: DraftValues = isReadOnly && loggedValues
            ? loggedValues
            : savedDraft
                ? { ...savedDraft }
                : loggedValues
                    ? { ...loggedValues }
                    : defaultValues;
        const recommendedWeight = recommendation?.learned ? recommendation.weight : null;

        row.append(number, last);

        const fieldSpecs = [
            {
                key: "weight" as const,
                mobileLabel: set.bodyweight ? `+${exercise.unit}` : exercise.unit,
                ariaLabel: `weight in ${exercise.unit}`,
                min: "0",
                max: "2000",
                step: "any",
                inputMode: "decimal",
                enterKeyHint: "next",
                placeholder: set.bodyweight
                    ? "0"
                    : set.percentage && set.weight === null
                        ? `${set.percentage}%`
                        : recommendedWeight !== null
                            ? formatWeight(recommendedWeight)
                            : "—",
            },
            {
                key: "reps" as const,
                mobileLabel: "Reps",
                ariaLabel: "reps",
                min: "1",
                max: "100",
                step: "1",
                inputMode: "numeric",
                enterKeyHint: "next",
                placeholder: formatRepTarget(set),
            },
            {
                key: "rir" as const,
                mobileLabel: "RIR",
                ariaLabel: `actual RIR (target ${set.rir})`,
                min: "0",
                max: "10",
                step: "1",
                inputMode: "numeric",
                enterKeyHint: "done",
                placeholder: "—",
            },
        ];

        const inputs: Partial<Record<"weight" | "reps" | "rir", HTMLInputElement>> = {};

        for (const spec of fieldSpecs) {
            const field = node("label", "set-field");
            field.append(node("span", "field-label", spec.mobileLabel));
            const input = node("input", "set-input");
            input.type = "number";
            input.inputMode = spec.inputMode;
            input.enterKeyHint = spec.enterKeyHint;
            input.min = spec.min;
            input.max = spec.max;
            input.step = spec.step;
            input.id = `${set.id}-${spec.key}`;
            input.setAttribute("aria-label", `Set ${set.number} ${spec.ariaLabel}`);
            input.value = values[spec.key];
            input.readOnly = isReadOnly;
            input.placeholder = spec.placeholder;
            inputs[spec.key] = input;

            if (isReadOnly) {
                input.addEventListener("click", () => this.beginEditSet(set, session, values, spec.key));
                input.addEventListener("keydown", event => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    this.beginEditSet(set, session, values, spec.key);
                });
            } else {
                input.addEventListener("focus", () => {
                    if (input.value) input.select();
                    if (spec.key === "weight") onWeightPreview?.(input.value);
                });
                input.addEventListener("input", () => {
                    if (this.log.active !== session) return;
                    values[spec.key] = input.value;
                    session.drafts[set.id] = { ...values };
                    if (spec.key === "weight") onWeightPreview?.(input.value);
                    this.scheduleDraftSave();
                });
                input.addEventListener("blur", () => this.flushDraftSave());
                input.addEventListener("keydown", event => {
                    if (event.key === "Escape" && isEditing) {
                        event.preventDefault();
                        this.cancelEditSet(set, session);
                        return;
                    }
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (spec.key === "weight") inputs.reps?.focus();
                    else if (spec.key === "reps") inputs.rir?.focus();
                    else toggle.click();
                });
            }

            field.append(input);
            row.append(field);
        }

        const toggle = button("", "log-set", () => {
            if (this.log.active !== session) return;
            if (isReadOnly) {
                this.beginEditSet(set, session, values, "log");
                return;
            }
            if (inputs.weight?.validity.badInput) {
                this.announce("Enter a valid numeric weight.");
                inputs.weight.focus();
                return;
            }
            if (inputs.reps?.validity.badInput) {
                this.announce("Enter a whole number of reps (1–100).");
                inputs.reps.focus();
                return;
            }
            if (inputs.rir?.validity.badInput) {
                this.announce("RIR must be a whole number from 0 to 10 (or leave blank).");
                inputs.rir.focus();
                return;
            }

            const currentValues: DraftValues = {
                weight: inputs.weight?.value ?? values.weight,
                reps: inputs.reps?.value ?? values.reps,
                rir: inputs.rir?.value ?? values.rir,
            };

            if (!currentValues.weight.trim()) {
                this.announce("Enter a weight to log this set.");
                inputs.weight?.focus();
                return;
            }
            const weightNum = Number(currentValues.weight);
            if (!Number.isFinite(weightNum) || weightNum > 2000 || (set.bodyweight ? weightNum < 0 : weightNum <= 0)) {
                this.announce(set.bodyweight
                    ? "Enter a valid added weight (0 or more)."
                    : "Enter a weight greater than 0 for this exercise.");
                inputs.weight?.focus();
                inputs.weight?.select();
                return;
            }
            const repsNum = Number(currentValues.reps);
            if (!currentValues.reps.trim() || !Number.isInteger(repsNum) || repsNum < 1 || repsNum > 100) {
                this.announce("Enter a whole number of reps (1–100).");
                inputs.reps?.focus();
                inputs.reps?.select();
                return;
            }
            const performance = readPerformance(currentValues, set.bodyweight);
            if (!performance) {
                this.announce("RIR must be a whole number from 0 to 10 (or leave blank).");
                inputs.rir?.focus();
                inputs.rir?.select();
                return;
            }

            const loggedAt = logged ? logged.loggedAt : Date.now();
            const loggedEntry: LoggedSet = {
                ...performance,
                exercise: exercise.name,
                setId: set.id,
                number: set.number,
                warmup: set.phase === "Warm-up",
                loggedAt,
                unit: exercise.unit,
                bodyweight: set.bodyweight,
                targetReps: set.reps,
                ...(set.maxReps !== undefined ? { targetMaxReps: set.maxReps } : {}),
            };
            const nextDrafts = { ...session.drafts };
            delete nextDrafts[set.id];
            const nextSets = [...session.sets.filter(item => item.setId !== set.id), loggedEntry];
            const nextActive: ActiveWorkout = { ...session, sets: nextSets, drafts: nextDrafts };

            const status = this.commitLog(
                { ...this.log, active: nextActive },
                isEditing ? `Set ${set.number} updated.` : `Set ${set.number} logged.`,
            );
            if (status === "conflict" || status === "aborted") return;
            this.editingSetIds.delete(set.id);
            this.sessionConfirm = null;
            this.render();
            document.getElementById(`${set.id}-log`)?.focus({ preventScroll: true });
        }, "check");
        toggle.id = `${set.id}-log`;
        toggle.setAttribute("aria-label", `${isReadOnly ? "Edit" : isEditing ? "Save" : "Log"} set ${set.number}`);
        toggle.setAttribute("aria-pressed", String(isReadOnly));
        row.append(toggle);

        if (isEditing) {
            const editActions = node("div", "set-edit-actions");
            editActions.append(
                button("Unlog", "outline danger compact-btn", () => this.unlogSet(set, session)),
                button("Cancel edit", "outline compact-btn", () => this.cancelEditSet(set, session)),
            );
            row.append(editActions);
        }

        return { row, initialWeight: values.weight };
    }

    private exportLog(): void {
        this.flushDraftSave();
        const payload = JSON.stringify(this.log, null, 2);
        const blob = new Blob([payload], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const stamp = new Date().toISOString().slice(0, 10);
        const link = node("a");
        link.href = url;
        link.download = `fitness-tracker-backup-${stamp}.json`;
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), EXPORT_URL_REVOKE_MS);

        const count = this.log.history.length;
        if (count > 0 && this.log.active) {
            this.announce(`Exported ${count} workout ${count === 1 ? "session" : "sessions"} and your active workout.`);
        } else if (count > 0) {
            this.announce(`Exported ${count} workout ${count === 1 ? "session" : "sessions"}.`);
        } else if (this.log.active) {
            this.announce("Exported your active workout.");
        }
    }

    private async importLogFile(file: File): Promise<void> {
        if (file.size > MAX_BACKUP_IMPORT_BYTES) {
            this.announce("That backup file is too large to import.");
            return;
        }
        try {
            const text = await file.text();
            const parsed = parseBackupImport(text);
            if (!parsed.ok) {
                this.announce(parsed.message);
                return;
            }
            const merged = mergeWorkoutHistory(this.log.history, parsed.history);
            const restoreActive = Boolean(parsed.active && !this.log.active);
            if (merged.added === 0 && !restoreActive) {
                this.announce(parsed.active && this.log.active
                    ? "All completed workouts are already in History. Finish or cancel your current workout to import an active session."
                    : "All workouts in that file are already in your History.");
                return;
            }
            const nextActive = restoreActive ? parsed.active : this.log.active;
            const message = merged.added > 0 && restoreActive
                ? `Imported ${merged.added} ${merged.added === 1 ? "workout" : "workouts"} and restored your active workout.`
                : restoreActive
                    ? "Restored active workout from backup."
                    : `Imported ${merged.added} ${merged.added === 1 ? "workout" : "workouts"} into History.`;
            const status = this.commitLog(
                { active: nextActive, history: merged.history },
                message,
                false,
            );
            if (status !== "saved") return;
            if (restoreActive && nextActive) {
                if (this.plans[nextActive.dayIndex]) {
                    this.dayIndex = nextActive.dayIndex;
                }
                this.reconcileRestNotification(nextActive);
            } else {
                const cycleStatus = this.getCycleStatus();
                if (cycleStatus.shouldPersist && cycleStatus.lastCompleted) {
                    this.persistCycleProgress({
                        program: this.program.title,
                        dayIndex: cycleStatus.lastCompleted.dayIndex,
                        dayName: cycleStatus.lastCompleted.dayName,
                        completedAt: cycleStatus.lastCompleted.completedAt,
                    });
                    if (!nextActive) {
                        this.dayIndex = cycleStatus.nextDayIndex;
                    }
                }
            }
            this.render();
        } catch {
            this.announce("Could not read that backup file.");
        }
    }

    private deleteHistorySession(sessionId: string): void {
        const deleted = this.log.history.find(session => session.id === sessionId);
        const nextHistory = this.log.history.filter(session => session.id !== sessionId);
        if (nextHistory.length === this.log.history.length) return;
        const status = this.commitLog({ ...this.log, history: nextHistory }, "Workout deleted from History.");
        if (status === "conflict" || status === "aborted") return;
        if (deleted
            && this.cycleProgress
            && deleted.program === this.cycleProgress.program
            && (deleted.finishedAt ?? deleted.startedAt) === this.cycleProgress.completedAt) {
            const recomputed = resolveCycleStatus(this.program, nextHistory, null);
            if (recomputed.lastCompleted) {
                this.persistCycleProgress({
                    program: this.program.title,
                    dayIndex: recomputed.lastCompleted.dayIndex,
                    dayName: recomputed.lastCompleted.dayName,
                    completedAt: recomputed.lastCompleted.completedAt,
                });
            } else {
                this.cycleProgress = null;
                clearCycleProgress(this.storage, this.cookies);
            }
        }
        this.pendingDeleteId = null;
        this.openHistoryIds.delete(sessionId);
        this.render();
        this.focusHeading();
    }

    private renderHistory(): void {
        const header = pageHeader("History", "Your completed workouts and logged sets");
        const toolbar = node("div", "history-toolbar");
        const exportBtn = button("Export JSON", "outline compact-btn", () => this.exportLog(), "download");
        exportBtn.disabled = this.log.history.length === 0 && !this.log.active;
        const fileInput = node("input", "sr-only");
        fileInput.type = "file";
        fileInput.accept = "application/json,.json";
        fileInput.setAttribute("aria-label", "Import workout history JSON");
        fileInput.addEventListener("change", () => {
            const file = fileInput.files?.[0];
            if (file) void this.importLogFile(file);
            fileInput.value = "";
        });
        const importBtn = button("Import JSON", "outline compact-btn", () => fileInput.click(), "upload");
        toolbar.append(exportBtn, importBtn, fileInput);
        header.append(toolbar);
        this.screen.replaceChildren(header);

        const stack = node("div", "stack history-stack");
        if (!this.log.history.length) {
            const empty = node("section", "card empty-state");
            empty.append(
                icon("history"),
                node("h2", "", "No workouts logged yet"),
                node("p", "", "Finish a workout to see its sets here, or import a JSON backup."),
                button(this.log.active ? "Resume workout" : "View workouts", "outline", () => {
                    this.view = "workout";
                    this.render();
                    this.scrollToTop();
                    this.focusHeading();
                }),
            );
            stack.append(empty);
        } else {
            const totalSets = this.log.history.reduce((sum, session) => sum + session.sets.length, 0);
            const latest = this.log.history[0]!;
            const latestLabel = formatShortCompletedDate(latest.finishedAt ?? latest.startedAt) || "—";
            const summaryBar = node("section", "card history-summary-bar");
            summaryBar.setAttribute("aria-label", "History summary");
            const stats: Array<[string, string]> = [
                ["Sessions", String(this.log.history.length)],
                ["Sets logged", String(totalSets)],
                ["Latest", latestLabel],
            ];
            for (const [label, value] of stats) {
                const cell = node("div", "history-stat");
                cell.append(node("span", "history-stat-label", label), node("strong", "history-stat-value", value));
                summaryBar.append(cell);
            }
            stack.append(summaryBar);
        }

        const footers = new Map<string, HTMLElement>();
        const updateFooter = (sessionId: string, focusAction?: "confirm" | "delete") => {
            const footer = footers.get(sessionId);
            if (!footer) return;
            footer.replaceChildren();
            if (this.pendingDeleteId === sessionId) {
                const confirmBtn = button("Confirm delete", "primary compact-btn", () => this.deleteHistorySession(sessionId));
                const cancelBtn = button("Cancel", "outline compact-btn", () => {
                    this.pendingDeleteId = null;
                    updateFooter(sessionId, "delete");
                });
                footer.append(node("span", "delete-prompt", "Remove this session?"), confirmBtn, cancelBtn);
                if (focusAction === "confirm") confirmBtn.focus({ preventScroll: true });
            } else {
                const deleteBtn = button("Delete session", "outline danger compact-btn", () => {
                    const previousPending = this.pendingDeleteId;
                    this.pendingDeleteId = sessionId;
                    if (previousPending && previousPending !== sessionId) {
                        updateFooter(previousPending);
                    }
                    updateFooter(sessionId, "confirm");
                }, "trash");
                footer.append(deleteBtn);
                if (focusAction === "delete") deleteBtn.focus({ preventScroll: true });
            }
        };

        for (const session of this.log.history) {
            const card = node("details", "card history-card");
            if (this.openHistoryIds.has(session.id) || this.pendingDeleteId === session.id) {
                card.open = true;
            }
            card.addEventListener("toggle", () => {
                if (card.open) this.openHistoryIds.add(session.id);
                else this.openHistoryIds.delete(session.id);
            });
            const summary = node("summary", "history-summary");
            const date = new Date(session.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
            const dur = formatSessionDuration(session.startedAt, session.finishedAt);
            const metaParts = [date];
            if (dur) metaParts.push(dur);
            metaParts.push(session.program);
            const copy = node("div", "list-copy");
            copy.append(node("strong", "", session.name), node("span", "", metaParts.join(" · ")));
            summary.append(icon("history"), copy, node("span", "list-hint", `${session.sets.length} sets`), icon("right"));
            card.append(summary);

            const groups = new Map<string, LoggedSet[]>();
            for (const set of session.sets) {
                const list = groups.get(set.exercise);
                if (list) list.push(set);
                else groups.set(set.exercise, [set]);
            }
            for (const [name, sets] of groups) {
                const detail = node("section", "history-detail");
                const detailHead = node("div", "history-detail-head");
                detailHead.append(node("h3", "", name));
                const knownBodyweight = this.bodyweightExerciseKeys.has(exerciseKey(name));
                const explicitUnit = this.explicitUnits.get(exerciseKey(name));
                const topE1rm = getExerciseTopE1rm(sets, name, knownBodyweight, explicitUnit);
                if (topE1rm) {
                    detailHead.append(node("span", "history-e1rm", `e1RM ${formatWeight(topE1rm.value)} ${topE1rm.unit}`));
                }
                detail.append(detailHead);
                for (const set of [...sets].sort((a, b) => a.number - b.number)) {
                    const row = node("div", "history-set");
                    row.append(
                        node("span", "", `Set ${set.number}${set.warmup ? " · Warm-up" : ""}`),
                        node("strong", "", formatSetSummary(set, explicitUnit, knownBodyweight)),
                        node("span", "", set.rir === null ? "RIR —" : `${set.rir} RIR`),
                    );
                    detail.append(row);
                }
                card.append(detail);
            }

            const footer = node("div", "history-card-footer");
            footers.set(session.id, footer);
            updateFooter(session.id);
            card.append(footer);
            stack.append(card);
        }
        this.screen.append(stack);
    }

    private renderProgram(): void {
        this.screen.replaceChildren(pageHeader("Program", this.program.title));
        const layout = node("div", "workspace-grid program-grid");
        const main = node("div", "stack");
        const plan = this.plans[this.dayIndex];
        const day = this.program.days[this.dayIndex];
        if (plan) main.append(this.exercisePreview(plan, day?.name));
        if (this.trainingMaxes.length > 0) {
            const maxes = node("section", "card");
            maxes.append(node("h2", "card-heading", "Training maxes"));
            for (const max of this.trainingMaxes) {
                const row = node("div", "list-row");
                const explicitUnit = this.explicitUnits.get(exerciseKey(max.exerciseName));
                const unit = weightUnit(max.exerciseName, explicitUnit);
                const converted = Math.round(displayWeight(max.weight, max.exerciseName, explicitUnit) * 2) / 2;
                row.append(
                    node("strong", "", max.exerciseName),
                    node("span", "max-value", `${formatWeight(converted)} ${unit}`),
                );
                maxes.append(row);
            }
            main.append(maxes);
        }
        layout.append(main, this.dayPicker());
        this.screen.append(layout);
    }
}

function hydrateStaticIcons(): void {
    document.querySelectorAll<HTMLElement>("[data-icon]").forEach(element => {
        if (element.childElementCount === 0) {
            element.append(icon(element.dataset.icon ?? ""));
        }
    });
}

function toFetchOutcome(result: PromiseSettledResult<unknown>): FetchOutcome {
    return result.status === "fulfilled"
        ? { ok: true, value: result.value }
        : { ok: false, error: result.reason };
}

async function bootstrap(): Promise<void> {
    hydrateStaticIcons();
    const screen = document.getElementById("screen");
    const notice = document.getElementById("notice");
    if (!screen || !notice) return;

    const storage = getBrowserStorage();
    const [programResult, maxesResult] = await Promise.allSettled([
        loadJson("/workouts/current.json"),
        loadJson("/workouts/onerepmax.json"),
    ]);

    const cached = loadCachedProgram(storage);
    const resolution = resolveBootData(
        toFetchOutcome(programResult),
        toFetchOutcome(maxesResult),
        cached,
    );

    if (!resolution.ok) {
        renderFatalError(screen, resolution.message);
        return;
    }

    if (resolution.shouldCache) {
        saveCachedProgram(storage, resolution.program, resolution.trainingMaxes);
    }
    new FitnessTracker(screen, notice, resolution.program, resolution.trainingMaxes, resolution.bootNotice);
}

function renderFatalError(screen: HTMLElement, messageText: string): void {
    const box = node("section", "card empty-state");
    const message = node("p", "load-error", messageText);
    message.setAttribute("role", "alert");
    const retry = button("Retry", "primary", () => {
        screen.replaceChildren(pageHeader("Workouts", ""), node("p", "", "Loading your program…"));
        void bootstrap();
    });
    box.append(node("h2", "", "Could not load workout program"), message, retry);
    screen.replaceChildren(pageHeader("Workouts", ""), box);
}

void bootstrap();
