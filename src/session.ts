import { formatWeight, type WeightUnit, type WorkoutProgram } from "./core.js";
import { estimateOneRepMax, type Recommendation } from "./strength.js";
import {
    convertWeight,
    exerciseKey,
    weightUnit,
    type ActiveWorkout,
    type DraftValues,
    type LoggedSet,
    type PlannedExercise,
    type PlannedSet,
} from "./workout-log.js";

export interface TimerState {
    elapsedSeconds: number;
    elapsedText: string;
    elapsedAriaLabel: string;
    hasRest: boolean;
    restRemainingSeconds: number;
    restOvertimeSeconds: number;
    isRestReady: boolean;
    restText: string;
    restAriaLabel: string;
}

export function formatDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
    const whole = Math.floor(seconds);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function computeTimerState(
    startedAt: number,
    lastLoggedAt: number,
    restSeconds: number,
    now: number,
): TimerState {
    const elapsedSeconds = Number.isFinite(now - startedAt)
        ? Math.max(0, Math.floor((now - startedAt) / 1000))
        : 0;
    const elapsedText = formatDuration(elapsedSeconds);
    const elapsedAriaLabel = `Elapsed time ${elapsedText}`;

    if (!Number.isFinite(lastLoggedAt) || lastLoggedAt <= 0) {
        return {
            elapsedSeconds,
            elapsedText,
            elapsedAriaLabel,
            hasRest: false,
            restRemainingSeconds: restSeconds,
            restOvertimeSeconds: 0,
            isRestReady: false,
            restText: "—:—",
            restAriaLabel: "Rest timer not started",
        };
    }

    const sinceLast = Number.isFinite(now - lastLoggedAt)
        ? Math.max(0, Math.floor((now - lastLoggedAt) / 1000))
        : 0;
    const remaining = restSeconds - sinceLast;

    if (remaining > 0) {
        const restText = formatDuration(remaining);
        return {
            elapsedSeconds,
            elapsedText,
            elapsedAriaLabel,
            hasRest: true,
            restRemainingSeconds: remaining,
            restOvertimeSeconds: 0,
            isRestReady: false,
            restText,
            restAriaLabel: `Rest remaining ${restText}`,
        };
    }

    const overtime = -remaining;
    const overtimeText = formatDuration(overtime);
    return {
        elapsedSeconds,
        elapsedText,
        elapsedAriaLabel,
        hasRest: true,
        restRemainingSeconds: 0,
        restOvertimeSeconds: overtime,
        isRestReady: true,
        restText: overtime === 0 ? "Ready" : `Ready +${overtimeText}`,
        restAriaLabel: overtime === 0
            ? "Rest complete, ready for next set"
            : `Rest complete, ${overtimeText} overtime`,
    };
}

function delayToNextSecond(origin: number, now: number): number {
    if (!Number.isFinite(now - origin) || now < origin) return 1000;
    const remainder = (now - origin) % 1000;
    return remainder === 0 ? 1000 : Math.max(50, 1000 - remainder);
}

export function computeNextTickDelay(startedAt: number, now: number, lastLoggedAt = 0): number {
    const elapsedDelay = delayToNextSecond(startedAt, now);
    if (!Number.isFinite(lastLoggedAt) || lastLoggedAt <= 0 || now < lastLoggedAt) {
        return elapsedDelay;
    }
    return Math.min(elapsedDelay, delayToNextSecond(lastLoggedAt, now));
}

export function matchesProgram(
    session: ActiveWorkout,
    program: WorkoutProgram,
    plans: readonly PlannedExercise[][],
): boolean {
    const plan = plans[session.dayIndex];
    const day = program.days[session.dayIndex];
    if (!plan || !day) return false;
    return session.program === program.title
        && session.name === day.name
        && plan.some(exercise => exercise.sets.length > 0)
        && session.sets.every(logged => plan.some(exercise =>
            exercise.name === logged.exercise
            && exercise.sets.some(set => set.id === logged.setId && (set.phase === "Warm-up") === logged.warmup),
        ));
}

export function getCarryForwardWeight(
    set: PlannedSet,
    exerciseName: string,
    sessionSets: readonly LoggedSet[],
    previous: LoggedSet | undefined,
    targetUnit?: WeightUnit,
): string {
    if (!set.bodyweight && set.weight !== null) return formatWeight(set.weight);
    const key = exerciseKey(exerciseName);
    const isWarmup = set.phase === "Warm-up";
    const destUnit = targetUnit ?? set.unit ?? weightUnit(exerciseName);
    const formatCarried = (item: LoggedSet): string => {
        const srcUnit = item.unit ?? weightUnit(item.exercise);
        if (srcUnit === destUnit || item.weight === 0) return formatWeight(item.weight);
        const converted = Math.max(0.5, Math.round(convertWeight(item.weight, srcUnit, destUnit) * 2) / 2);
        return formatWeight(converted);
    };
    const recentToday = sessionSets
        .filter(item =>
            exerciseKey(item.exercise) === key
            && item.warmup === isWarmup
            && (set.bodyweight || item.weight > 0),
        )
        .sort((a, b) => (b.number - a.number) || (b.loggedAt - a.loggedAt))[0];
    if (recentToday) return formatCarried(recentToday);
    if (previous && (set.bodyweight || previous.weight > 0)) return formatCarried(previous);
    return set.bodyweight ? "0" : "";
}

export function getDefaultSetValues(
    set: PlannedSet,
    exerciseName: string,
    sessionSets: readonly LoggedSet[],
    previous: LoggedSet | undefined,
    recommendation: Recommendation | null,
    targetUnit?: WeightUnit,
): DraftValues {
    if (recommendation?.learned && recommendation.weight !== null) {
        return {
            weight: formatWeight(recommendation.weight),
            reps: String(recommendation.reps),
            rir: "",
        };
    }
    return {
        weight: getCarryForwardWeight(set, exerciseName, sessionSets, previous, targetUnit),
        reps: String(set.reps),
        rir: "",
    };
}

export function getExerciseTopE1rm(
    sets: readonly LoggedSet[],
    exerciseName: string,
    knownBodyweight = false,
    fallbackUnit?: WeightUnit,
): { value: number; unit: WeightUnit } | null {
    if (knownBodyweight) return null;
    const working = sets.filter(set => !set.warmup);
    if (working.length === 0) return null;
    if (working.some(set => set.bodyweight === true || set.weight === 0)) return null;

    const unit = working[0]?.unit ?? fallbackUnit ?? weightUnit(exerciseName);
    let top = 0;
    for (const set of working) {
        if (set.weight <= 0) continue;
        const srcUnit = set.unit ?? fallbackUnit ?? weightUnit(set.exercise);
        const normalizedWeight = srcUnit === unit ? set.weight : convertWeight(set.weight, srcUnit, unit);
        const estimated = estimateOneRepMax({ weight: normalizedWeight, reps: set.reps, rir: set.rir });
        if (estimated !== null && estimated > top) top = estimated;
    }
    if (top <= 0) return null;
    return { value: Math.round(top), unit };
}

export function formatSetSummary(set: LoggedSet, fallbackUnit?: WeightUnit, knownBodyweight = false): string {
    if (set.weight === 0) return `BW × ${set.reps}`;
    const unit = set.unit ?? fallbackUnit ?? weightUnit(set.exercise);
    if (set.bodyweight || knownBodyweight) return `BW + ${formatWeight(set.weight)} ${unit} × ${set.reps}`;
    return `${formatWeight(set.weight)} ${unit} × ${set.reps}`;
}

export function formatSessionDuration(startedAt: number, finishedAt: number | null): string | null {
    if (finishedAt === null || !Number.isFinite(finishedAt - startedAt) || finishedAt < startedAt) {
        return null;
    }
    const minutes = Math.round((finishedAt - startedAt) / 60000);
    if (minutes < 1) return "<1 min";
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

export function formatRepTarget(set: PlannedSet): string {
    if (set.maxReps !== undefined && set.maxReps !== set.reps) {
        return `${set.reps}–${set.maxReps}`;
    }
    return `${set.reps}${set.isAmrap ? "+" : ""}`;
}
