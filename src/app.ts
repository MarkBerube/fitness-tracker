import { formatWeight, parseTrainingMaxFile, parseWorkoutProgram, type TrainingMax, type WorkoutProgram } from "./core.js";
import { recommendSet, type Recommendation } from "./strength.js";
import { displayWeight, exerciseKey, parseWorkoutLog, planDay, readPerformance, weightUnit, type ActiveWorkout, type DraftValues, type LoggedSet, type PlannedSet } from "./workout-log.js";

const STORAGE_KEY = "fitness-tracker-v10-workout-log-v1";
const REST_SECONDS = 120;
const paths: Record<string, string> = {
    lift: '<path d="M7 7v10m10-10v10M4 9v6m16-6v6M7 12h10M2 12h2m16 0h2"/>',
    history: '<path d="M3 12a9 9 0 1 1 2.64 6.36M3 12V5m0 7h7m2-5v5l3 2"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    spark: '<path d="M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10ZM20 2v4m-2-2h4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    rest: '<path d="M9 2h6m-3 0v4m6 0 2 2"/><circle cx="12" cy="14" r="7"/><path d="M12 10v4"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
};

function icon(name: string): HTMLSpanElement {
    const span = node("span", "icon");
    span.setAttribute("aria-hidden", "true");
    span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name] ?? ""}</svg>`;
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

async function loadJson(path: string): Promise<unknown> {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`Could not load ${path}.`);
    return response.json() as Promise<unknown>;
}

function readLocal(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
}

function duration(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function pageHeader(title: string, subtitle: string): HTMLElement {
    const header = node("header", "page-header");
    header.append(node("h1", "", title), node("p", "", subtitle));
    return header;
}

function setSummary(set: LoggedSet): string {
    return `${formatWeight(set.weight)} ${weightUnit(set.exercise)} × ${set.reps}`;
}

type View = "workout" | "history" | "program";

class FitnessTracker {
    private readonly screen = document.getElementById("screen")!;
    private readonly notice = document.getElementById("notice")!;
    private storedLog = readLocal(STORAGE_KEY);
    private log = parseWorkoutLog(this.storedLog);
    private readonly program: WorkoutProgram;
    private readonly trainingMaxes: TrainingMax[];
    private readonly plans: ReturnType<typeof planDay>[];
    private view: View = "workout";
    private dayIndex: number;
    private noticeTimeout: number | undefined;
    private elapsed: HTMLElement | null = null;
    private rest: HTMLElement | null = null;

    constructor(program: WorkoutProgram, trainingMaxes: TrainingMax[]) {
        this.program = program;
        this.trainingMaxes = trainingMaxes;
        const maxes = new Map(trainingMaxes.map(max => [exerciseKey(max.exerciseName), max.weight]));
        this.plans = program.days.map((day, index) => planDay(day, index, maxes));
        const active = this.log.active;
        const lastDay = this.log.history.find(session => session.program === program.title)?.dayIndex ?? -1;
        this.dayIndex = active && this.plans[active.dayIndex] ? active.dayIndex : (lastDay + 1) % program.days.length;
        document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach(control => {
            control.addEventListener("click", () => {
                this.view = control.dataset.view as View;
                this.render();
                this.scrollToTop();
                this.screen.querySelector("h1")?.focus();
            });
        });
        window.addEventListener("storage", event => {
            if (event.key === STORAGE_KEY || event.key === null) this.syncLog(readLocal(STORAGE_KEY));
        });
        this.render();
        window.setInterval(() => this.updateTimers(), 1000);
    }

    private save(): void {
        try {
            const current = localStorage.getItem(STORAGE_KEY);
            if (this.syncLog(current)) {
                this.announce("This workout changed in another tab. Review the latest log and retry your edit.");
                return;
            }
            const serialized = JSON.stringify(this.log);
            localStorage.setItem(STORAGE_KEY, serialized);
            this.storedLog = serialized;
        } catch {
            this.announce("Device storage is unavailable. Changes may be lost when you close this page.");
        }
    }

    private syncLog(serialized: string | null): boolean {
        if (serialized === this.storedLog) return false;
        this.storedLog = serialized;
        this.log = parseWorkoutLog(serialized);
        if (this.log.active && this.plans[this.log.active.dayIndex]) this.dayIndex = this.log.active.dayIndex;
        this.render();
        return true;
    }

    private announce(message: string): void {
        window.clearTimeout(this.noticeTimeout);
        this.notice.textContent = message;
        this.notice.hidden = false;
        this.noticeTimeout = window.setTimeout(() => { this.notice.hidden = true; }, 4200);
    }

    private scrollToTop(): void {
        window.scrollTo(0, 0);
    }

    private render(): void {
        this.elapsed = null;
        this.rest = null;
        document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach(control => {
            if (control.dataset.view === this.view) control.setAttribute("aria-current", "page");
            else control.removeAttribute("aria-current");
        });
        if (this.view === "history") this.renderHistory();
        else if (this.view === "program") this.renderProgram();
        else if (this.log.active && this.matchesProgram(this.log.active)) this.renderLogger(this.log.active);
        else this.renderDashboard();
        this.screen.querySelector("h1")?.setAttribute("tabindex", "-1");
        this.updateTimers();
    }

    private matchesProgram(session: ActiveWorkout): boolean {
        const plan = this.plans[session.dayIndex];
        return session.program === this.program.title && session.name === this.program.days[session.dayIndex]?.name
            && !!plan?.some(exercise => exercise.sets.length)
            && session.sets.every(logged => plan.some(exercise => exercise.name === logged.exercise
                && exercise.sets.some(set => set.id === logged.setId && (set.phase === "Warm-up") === logged.warmup)));
    }

    private renderDashboard(): void {
        this.screen.replaceChildren(pageHeader("Workouts", "Your strength training log"));
        if (this.log.active) {
            const unresolved = node("section", "card recovery");
            unresolved.append(node("p", "", "The program changed while this workout was open."),
                button("Finish saved workout", "primary", () => this.finishWorkout()));
            this.screen.append(unresolved);
            return;
        }

        const layout = node("div", "workspace-grid dashboard-grid");
        const main = node("div", "stack");
        const plan = this.plans[this.dayIndex]!;
        const setCount = plan.reduce((sum, exercise) => sum + exercise.sets.length, 0);
        const hero = node("section", "workout-hero");
        const heroContent = node("div", "hero-content");
        const day = this.program.days[this.dayIndex]!;
        const kicker = node("p", "hero-kicker");
        kicker.append(icon("layers"), document.createTextNode(this.program.title));
        const start = button("Start workout", "primary start-button", () => this.startWorkout(), "arrow");
        start.disabled = setCount === 0;
        heroContent.append(kicker, node("h2", "", day.name), node("p", "hero-meta", `${plan.filter(exercise => exercise.sets.length).length} exercises · ${setCount} sets`), start);
        const mark = node("div", "hero-mark");
        mark.setAttribute("aria-hidden", "true");
        mark.append(icon("lift"));
        hero.append(heroContent, mark);
        main.append(hero, this.exercisePreview(this.dayIndex));
        layout.append(main, this.dayPicker());
        this.screen.append(layout);
    }

    private exercisePreview(dayIndex: number): HTMLElement {
        const card = node("section", "card");
        card.append(node("h2", "card-heading", "Exercises"));
        for (const [index, exercise] of this.plans[dayIndex]!.entries()) {
            const row = node("div", "list-row");
            const position = node("span", "list-number", String(index + 1).padStart(2, "0"));
            const label = node("div", "list-copy");
            const work = exercise.sets.filter(set => set.phase !== "Warm-up");
            const repCounts = work.map(set => set.reps);
            const low = Math.min(...repCounts);
            const high = Math.max(...work.map(set => set.maxReps ?? set.reps));
            label.append(node("strong", "", exercise.name), node("span", "", work.length
                ? `${work.length} working ${work.length === 1 ? "set" : "sets"} · ${low === high ? low : `${low}–${high}`} reps`
                : `${exercise.sets.length} planned sets`));
            row.append(position, label, node("span", "list-hint", `${exercise.sets.length} sets`));
            card.append(row);
        }
        return card;
    }

    private dayPicker(): HTMLElement {
        const picker = node("section", "card sidebar-card");
        picker.append(node("h2", "card-heading", "Program days"));
        this.program.days.forEach((day, index) => {
            const item = button(day.name, "day-option", () => {
                this.dayIndex = index;
                this.render();
                this.screen.querySelector<HTMLButtonElement>(".day-option[aria-pressed=true]")?.focus({ preventScroll: true });
            }, "right");
            item.setAttribute("aria-pressed", String(index === this.dayIndex));
            picker.append(item);
        });
        return picker;
    }

    private startWorkout(): void {
        if (this.log.active) return;
        const day = this.program.days[this.dayIndex];
        const first = this.plans[this.dayIndex]?.findIndex(exercise => exercise.sets.length > 0) ?? -1;
        if (!day || first === -1) return;
        this.log.active = {
            id: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
            dayIndex: this.dayIndex, name: day.name, program: this.program.title,
            startedAt: Date.now(), finishedAt: null, exerciseIndex: first, sets: [], drafts: {},
        };
        this.render();
        this.save();
        this.scrollToTop();
        this.screen.querySelector("h1")?.focus();
    }

    private finishWorkout(): void {
        const session = this.log.active;
        if (!session) return;
        const total = this.plans[session.dayIndex]?.reduce((sum, exercise) => sum + exercise.sets.length, 0) ?? 0;
        if (!session.sets.length && !window.confirm("End this workout without logging any sets?")) return;
        if (session.sets.length > 0 && session.sets.length < total && !window.confirm("Finish this workout with unlogged sets?")) return;
        if (session.sets.length) {
            const { drafts, exerciseIndex, ...finished } = session;
            this.log.history.unshift({ ...finished, finishedAt: Date.now() });
            this.view = "history";
            this.dayIndex = (session.dayIndex + 1) % this.program.days.length;
        }
        this.log.active = null;
        this.render();
        if (session.sets.length) this.announce("Workout saved to History.");
        this.save();
        this.scrollToTop();
        this.screen.querySelector("h1")?.focus();
    }

    private updateTimers(): void {
        const session = this.log.active;
        if (!session || !this.elapsed || !this.rest) return;
        const now = Date.now();
        const last = session.sets.reduce((latest, set) => Math.max(latest, set.loggedAt), 0);
        this.elapsed.textContent = duration(Math.max(0, Math.floor((now - session.startedAt) / 1000)));
        this.rest.textContent = last ? duration(Math.max(0, REST_SECONDS - Math.floor(Math.max(0, now - last) / 1000))) : "—:—";
    }

    private selectExercise(session: ActiveWorkout, index: number): void {
        session.exerciseIndex = index;
        this.render();
        this.save();
        this.scrollToTop();
        this.screen.querySelector("h1")?.focus();
    }

    private renderLogger(session: ActiveWorkout): void {
        const plan = this.plans[session.dayIndex]!;
        const index = plan[session.exerciseIndex]?.sets.length ? session.exerciseIndex : plan.findIndex(exercise => exercise.sets.length > 0);
        const exercise = plan[index]!;
        const done = new Map(session.sets.map(set => [set.setId, set]));
        const next = exercise.sets.find(set => !done.has(set.id));
        const nextWork = exercise.sets.find(set => set.phase !== "Warm-up" && !done.has(set.id));
        const exerciseDone = exercise.sets.filter(set => done.has(set.id)).length;
        const allSets = plan.reduce((sum, item) => sum + item.sets.length, 0);
        const loggedCount = plan.reduce((sum, item) => sum + item.sets.filter(set => done.has(set.id)).length, 0);
        const header = node("header", "session-heading");
        const sessionLabel = node("div", "session-name");
        sessionLabel.append(node("span", "session-dot"), node("strong", "", session.name), node("span", "session-set-count", `${loggedCount}/${allSets} sets`));
        header.append(sessionLabel, button("Finish", "outline finish", () => this.finishWorkout(), "check"));
        this.screen.replaceChildren(header);

        const layout = node("div", "workspace-grid logger-grid");
        const main = node("div", "stack");
        const timers = node("div", "timers");
        this.elapsed = node("strong", "", "0:00");
        this.rest = node("strong", "", "—:—");
        for (const [name, label, value] of [["clock", "Elapsed", this.elapsed], ["rest", "Rest", this.rest]] as const) {
            const timer = node("div", "timer");
            timer.append(icon(name), node("span", "", label), value);
            timers.append(timer);
        }

        const card = node("section", "card exercise-card");
        const title = node("div", "exercise-heading");
        const titleCopy = node("div");
        titleCopy.append(node("p", "eyebrow", `Exercise ${index + 1} of ${plan.length}`), node("h1", "", exercise.name),
            node("p", "exercise-status", `${exerciseDone} of ${exercise.sets.length} sets logged`));
        const controls = node("div", "exercise-controls");
        let previousIndex = index - 1;
        while (previousIndex >= 0 && !plan[previousIndex]?.sets.length) previousIndex -= 1;
        const followingIndex = plan.findIndex((item, itemIndex) => itemIndex > index && item.sets.length > 0);
        const previousButton = button("", "icon-button", () => this.selectExercise(session, previousIndex), "left");
        const nextButton = button("", "icon-button", () => this.selectExercise(session, followingIndex), "right");
        previousButton.setAttribute("aria-label", "Previous exercise");
        nextButton.setAttribute("aria-label", "Next exercise");
        previousButton.disabled = previousIndex < 0;
        nextButton.disabled = followingIndex < 0;
        controls.append(previousButton, nextButton);
        title.append(titleCopy, controls);
        card.append(title);

        const exerciseName = exerciseKey(exercise.name);
        const current = session.sets.filter(set => exerciseKey(set.exercise) === exerciseName && !set.warmup).reverse().sort((a, b) => b.loggedAt - a.loggedAt);
        const historical = this.log.history.map(past => past.sets.filter(set => exerciseKey(set.exercise) === exerciseName));
        const priorWork = historical.flatMap(sets => sets.filter(set => !set.warmup).sort((a, b) => b.loggedAt - a.loggedAt));
        if (nextWork) {
            const recommendation = recommendSet(nextWork, priorWork, current);
            card.append(this.recommendationCard(nextWork, recommendation, session));
        }

        const table = node("div", "set-table");
        const labels = node("div", "set-grid set-labels");
        for (const label of ["Set", "Previous", weightUnit(exercise.name), "Reps", "RIR", "Log"]) labels.append(node("span", "", label));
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
            table.append(this.renderSet(set, exercise.name, previous, done.get(set.id), session, set.id === next?.id));
        }
        const legend = node("p", "logger-note", "RIR = reps in reserve. Enter how many more reps you could have done.");
        card.append(table, legend);
        main.append(timers, card);

        const queue = node("section", "card sidebar-card queue");
        queue.append(node("h2", "card-heading", "Workout exercises"));
        plan.forEach((item, itemIndex) => {
            const count = item.sets.filter(set => done.has(set.id)).length;
            const entry = button(item.name, "day-option", () => this.selectExercise(session, itemIndex));
            entry.append(node("span", "queue-count", `${count}/${item.sets.length}`));
            entry.disabled = item.sets.length === 0;
            entry.setAttribute("aria-pressed", String(index === itemIndex));
            queue.append(entry);
        });
        layout.append(main, queue);
        this.screen.append(layout);
    }

    private recommendationCard(set: PlannedSet, recommendation: Recommendation, session: ActiveWorkout): HTMLElement {
        const card = node("section", "recommendation");
        const badge = node("div", "recommendation-icon");
        badge.append(icon("spark"));
        const copy = node("div", "recommendation-copy");
        const load = recommendation.weight === null ? "" : recommendation.weight === 0 ? "Bodyweight · " : `${formatWeight(recommendation.weight)} ${set.unit ?? "lb"} × `;
        const reps = !recommendation.learned && set.maxReps !== undefined && set.maxReps !== set.reps
            ? `${set.reps}–${set.maxReps}` : String(recommendation.reps);
        copy.append(node("p", "recommendation-label", recommendation.learned ? `Strength suggestion · Set ${set.number}` : `Program target · Set ${set.number}`),
            node("strong", "recommendation-value", `${load}${reps}${set.isAmrap && !recommendation.learned ? "+" : ""} reps · ${recommendation.rir} RIR`),
            node("p", "recommendation-detail", recommendation.explanation));
        if (recommendation.learned) {
            const sources: string[] = [];
            if (recommendation.samplesToday) sources.push(`${recommendation.samplesToday} today`);
            if (recommendation.samplesFromHistory) sources.push(`${recommendation.samplesFromHistory} from history`);
            copy.append(node("p", "recommendation-detail", `Working sets used · ${sources.join(" · ")}`));
        }
        card.append(badge, copy);
        if (recommendation.learned && recommendation.weight !== null) {
            const weight = recommendation.weight;
            card.append(button("Apply", "apply", () => {
                session.drafts[set.id] = { weight: String(weight), reps: String(recommendation.reps), rir: session.drafts[set.id]?.rir ?? "" };
                this.render();
                this.announce(`Applied target to set ${set.number}.`);
                this.save();
                const input = document.getElementById(`${set.id}-weight`);
                input?.focus({ preventScroll: true });
                input?.scrollIntoView({ block: "nearest" });
            }));
        }
        return card;
    }

    private renderSet(set: PlannedSet, exercise: string, previous: LoggedSet | undefined, logged: LoggedSet | undefined, session: ActiveWorkout, isNext: boolean): HTMLElement {
        const row = node("div", `set-grid set-row${logged ? " is-logged" : isNext ? " is-next" : ""}`);
        const number = node("span", "set-number", String(set.number));
        if (isNext) number.setAttribute("aria-current", "step");
        const last = node("div", "previous-set");
        if (previous) {
            last.append(node("span", "", setSummary(previous)), node("small", "", previous.rir === null ? "RIR —" : `${previous.rir} RIR`));
        } else {
            last.append(node("span", "", "—"));
        }

        const values: DraftValues = logged ? { weight: String(logged.weight), reps: String(logged.reps), rir: logged.rir === null ? "" : String(logged.rir) }
            : session.drafts[set.id] ?? { weight: set.weight === null ? "" : formatWeight(set.weight), reps: String(set.reps), rir: "" };
        row.append(number, last);
        for (const [key, label, min, max, step] of [["weight", `weight in ${weightUnit(exercise)}`, 0, 2000, "any"], ["reps", "reps", 1, 100, "1"], ["rir", "actual RIR", 0, 10, "1"]] as const) {
            const input = node("input", "set-input");
            input.type = "number";
            input.inputMode = key === "weight" ? "decimal" : "numeric";
            input.min = String(min);
            input.max = String(max);
            input.step = step;
            input.id = `${set.id}-${key}`;
            input.setAttribute("aria-label", `Set ${set.number} ${label}`);
            input.value = values[key];
            input.readOnly = !!logged;
            input.placeholder = key === "weight" && set.percentage && set.weight === null ? `${set.percentage}%` : "—";
            if (!logged) input.addEventListener("input", () => {
                values[key] = input.value;
                session.drafts[set.id] = values;
                this.save();
            });
            row.append(input);
        }

        const toggle = button("", "log-set", () => {
            const active = this.log.active;
            if (active !== session) return;
            if (logged) {
                session.sets = session.sets.filter(item => item.setId !== set.id);
                session.drafts[set.id] = values;
            } else {
                const invalid = Array.from(row.querySelectorAll<HTMLInputElement>("input")).find(input => !input.validity.valid);
                if (invalid) { invalid.reportValidity(); return; }
                const performance = readPerformance(values);
                if (!performance) {
                    this.announce("Enter a weight and reps to log this set.");
                    row.querySelector<HTMLInputElement>(values.weight === "" ? "input" : 'input[id$="-reps"]')?.focus();
                    return;
                }
                session.sets.push({ ...performance, exercise, setId: set.id, number: set.number, warmup: set.phase === "Warm-up", loggedAt: Date.now() });
                delete session.drafts[set.id];
            }
            this.render();
            this.announce(`Set ${set.number} ${logged ? "reopened" : "logged"}.`);
            this.save();
            document.getElementById(`${set.id}-log`)?.focus({ preventScroll: true });
        }, "check");
        toggle.id = `${set.id}-log`;
        toggle.setAttribute("aria-label", `${logged ? "Undo" : "Log"} set ${set.number}`);
        toggle.setAttribute("aria-pressed", String(!!logged));
        row.append(toggle);
        return row;
    }

    private renderHistory(): void {
        this.screen.replaceChildren(pageHeader("History", "Your completed workouts and logged sets"));
        const stack = node("div", "stack history-stack");
        if (!this.log.history.length) {
            const empty = node("section", "card empty-state");
            empty.append(icon("history"), node("h2", "", "No workouts logged yet"), node("p", "", "Finish a workout to see its sets here."),
                button(this.log.active ? "Resume workout" : "View workouts", "outline", () => { this.view = "workout"; this.render(); }));
            stack.append(empty);
        }
        for (const session of this.log.history) {
            const card = node("details", "card history-card");
            const summary = node("summary", "history-summary");
            const date = new Date(session.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
            const copy = node("div", "list-copy");
            copy.append(node("strong", "", session.name), node("span", "", `${date} · ${session.program}`));
            summary.append(icon("history"), copy, node("span", "list-hint", `${session.sets.length} sets`), icon("right"));
            card.append(summary);
            const groups = new Map<string, LoggedSet[]>();
            for (const set of session.sets) {
                if (!groups.has(set.exercise)) groups.set(set.exercise, []);
                groups.get(set.exercise)!.push(set);
            }
            for (const [name, sets] of groups) {
                const detail = node("section", "history-detail");
                detail.append(node("h3", "", name));
                for (const set of sets.sort((a, b) => a.number - b.number)) {
                    const row = node("div", "history-set");
                    row.append(node("span", "", `Set ${set.number}${set.warmup ? " · Warm-up" : ""}`),
                        node("strong", "", setSummary(set)), node("span", "", set.rir === null ? "RIR —" : `${set.rir} RIR`));
                    detail.append(row);
                }
                card.append(detail);
            }
            stack.append(card);
        }
        this.screen.append(stack);
    }

    private renderProgram(): void {
        this.screen.replaceChildren(pageHeader("Program", this.program.title));
        const layout = node("div", "workspace-grid");
        const main = node("div", "stack");
        const maxes = node("section", "card");
        maxes.append(node("h2", "card-heading", "Training maxes"));
        for (const max of this.trainingMaxes) {
            const row = node("div", "list-row");
            row.append(node("strong", "", max.exerciseName), node("span", "max-value", `${formatWeight(displayWeight(max.weight, max.exerciseName))} ${weightUnit(max.exerciseName)}`));
            maxes.append(row);
        }
        main.append(this.exercisePreview(this.dayIndex), maxes);
        layout.append(main, this.dayPicker());
        this.screen.append(layout);
    }
}

document.querySelectorAll<HTMLElement>("[data-icon]").forEach(element => element.append(icon(element.dataset.icon ?? "")));
Promise.all([loadJson("/workouts/current.json"), loadJson("/workouts/onerepmax.json")])
    .then(([program, maxes]) => new FitnessTracker(parseWorkoutProgram(program), parseTrainingMaxFile(maxes).exercises))
    .catch(error => {
        const screen = document.getElementById("screen");
        const message = node("p", "load-error", error instanceof Error ? error.message : "The workout program could not be loaded.");
        message.setAttribute("role", "alert");
        screen?.replaceChildren(pageHeader("Workouts", ""), message);
    });
