import { buildExtraSetId, formatWeight, type WeightUnit, type WorkoutDay, type WorkoutProgram } from "./core.js";
import type { CycleProgress } from "./storage.js";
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
    type WorkoutSession,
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

export const MAX_EXTRA_SETS_PER_EXERCISE = 20;

export function getExtraSetCount(
    session: ActiveWorkout,
    exerciseIndex: number,
    exerciseName: string,
): number {
    const rawRecorded = session.extraSets?.[String(exerciseIndex)] ?? 0;
    const recorded = Number.isInteger(rawRecorded) && rawRecorded > 0
        ? Math.min(MAX_EXTRA_SETS_PER_EXERCISE, rawRecorded)
        : 0;
    const prefix = `day${session.dayIndex}-workout${exerciseIndex}-extra`;
    let maxLoggedExtra = -1;
    for (const logged of session.sets) {
        if (logged.exercise !== exerciseName || !logged.setId.startsWith(prefix)) continue;
        const suffix = logged.setId.slice(prefix.length);
        if (!/^\d+$/.test(suffix)) continue;
        const parsed = Number.parseInt(suffix, 10);
        if (parsed >= 0 && parsed < MAX_EXTRA_SETS_PER_EXERCISE && parsed > maxLoggedExtra) {
            maxLoggedExtra = parsed;
        }
    }
    return Math.max(recorded, maxLoggedExtra + 1);
}

export function getSessionPlan(
    basePlan: readonly PlannedExercise[],
    session: ActiveWorkout,
): PlannedExercise[] {
    return basePlan.map((exercise, exerciseIndex) => {
        if (exercise.sets.length === 0) return exercise;
        const extraCount = getExtraSetCount(session, exerciseIndex, exercise.name);
        if (extraCount <= 0) return exercise;
        const workingSets = exercise.sets.filter(set => set.phase !== "Warm-up");
        const template = workingSets[workingSets.length - 1] ?? exercise.sets[exercise.sets.length - 1]!;
        const phase: PlannedSet["phase"] = template.phase === "Warm-up" ? "Working sets" : template.phase;
        const extras: PlannedSet[] = [];
        for (let i = 0; i < extraCount; i += 1) {
            extras.push({
                ...template,
                id: buildExtraSetId(session.dayIndex, exerciseIndex, i),
                number: exercise.sets.length + i + 1,
                phase,
            });
        }
        return {
            ...exercise,
            sets: [...exercise.sets, ...extras],
        };
    });
}

export function matchesProgram(
    session: ActiveWorkout,
    program: WorkoutProgram,
    plans: readonly PlannedExercise[][],
): boolean {
    const basePlan = plans[session.dayIndex];
    const day = program.days[session.dayIndex];
    if (!basePlan || !day) return false;
    const plan = getSessionPlan(basePlan, session);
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

export interface ProgramCycleDay {
    index: number;
    name: string;
    shortName: string;
    cycleName: string | null;
}

export interface ProgramCycleGroup {
    label: string;
    days: ProgramCycleDay[];
}

export interface GroupedProgramDays {
    grouped: boolean;
    groups: ProgramCycleGroup[];
}

const CYCLE_DAY_SEPARATOR = /^(.+?)\s+[·•]\s+(.+)$/;

export function groupProgramDays(days: readonly WorkoutDay[]): GroupedProgramDays {
    const parsed = days.map((day, index) => {
        const match = CYCLE_DAY_SEPARATOR.exec(day.name.trim());
        const cycleName = match?.[1]?.trim() || null;
        const shortName = match?.[2]?.trim() || day.name.trim();
        return { index, name: day.name, shortName, cycleName };
    });

    const allHaveCycle = parsed.length > 0 && parsed.every(item => item.cycleName !== null);
    if (allHaveCycle) {
        const groups: ProgramCycleGroup[] = [];
        const byLabel = new Map<string, ProgramCycleGroup>();
        for (const item of parsed) {
            const label = item.cycleName!;
            let group = byLabel.get(label);
            if (!group) {
                group = { label, days: [] };
                byLabel.set(label, group);
                groups.push(group);
            }
            group.days.push(item);
        }
        if (groups.length >= 2) {
            return { grouped: true, groups };
        }
    }

    return {
        grouped: false,
        groups: [{
            label: "Program days",
            days: days.map((day, index) => ({
                index,
                name: day.name,
                shortName: day.name,
                cycleName: null,
            })),
        }],
    };
}

export function pickDayInCycle(
    groups: readonly ProgramCycleGroup[],
    targetGroupIndex: number,
    currentDayIndex: number,
    nextDayIndex: number | null,
): number {
    const targetGroup = groups[targetGroupIndex];
    if (!targetGroup || targetGroup.days.length === 0) return currentDayIndex;
    if (targetGroup.days.some(day => day.index === currentDayIndex)) return currentDayIndex;

    if (nextDayIndex !== null && targetGroup.days.some(day => day.index === nextDayIndex)) {
        return nextDayIndex;
    }

    let currentShortName: string | null = null;
    let currentSlot = 0;
    for (const group of groups) {
        const slot = group.days.findIndex(day => day.index === currentDayIndex);
        if (slot >= 0) {
            currentShortName = group.days[slot]?.shortName ?? null;
            currentSlot = slot;
            break;
        }
    }

    if (currentShortName) {
        const sameName = targetGroup.days.find(day => day.shortName === currentShortName);
        if (sameName) return sameName.index;
    }

    return targetGroup.days[Math.min(currentSlot, targetGroup.days.length - 1)]!.index;
}

export interface ResolvedCycleDay {
    dayIndex: number;
    dayName: string;
    completedAt: number;
}

export interface CycleStatus {
    lastCompleted: ResolvedCycleDay | null;
    nextDayIndex: number;
    nextDayName: string;
    shouldPersist: boolean;
}

function matchProgramDayIndex(program: WorkoutProgram, dayIndex: number, dayName: string): number {
    if (program.days[dayIndex]?.name === dayName) return dayIndex;
    const byName = program.days.findIndex(day => day.name === dayName);
    if (byName >= 0) return byName;
    if (Number.isInteger(dayIndex) && dayIndex >= 0 && dayIndex < program.days.length) return dayIndex;
    return -1;
}

export function resolveCycleStatus(
    program: WorkoutProgram,
    history: readonly WorkoutSession[],
    savedProgress: CycleProgress | null,
): CycleStatus {
    let fromHistory: ResolvedCycleDay | null = null;
    for (const session of history) {
        if (session.program !== program.title) continue;
        const matchedIndex = matchProgramDayIndex(program, session.dayIndex, session.name);
        if (matchedIndex < 0) continue;
        const completedAt = session.finishedAt ?? session.startedAt;
        if (!Number.isFinite(completedAt) || completedAt <= 0) continue;
        if (!fromHistory || completedAt > fromHistory.completedAt) {
            fromHistory = {
                dayIndex: matchedIndex,
                dayName: program.days[matchedIndex]!.name,
                completedAt,
            };
        }
    }

    let fromSaved: ResolvedCycleDay | null = null;
    if (savedProgress && savedProgress.program === program.title) {
        const matchedIndex = matchProgramDayIndex(program, savedProgress.dayIndex, savedProgress.dayName);
        if (matchedIndex >= 0) {
            fromSaved = {
                dayIndex: matchedIndex,
                dayName: program.days[matchedIndex]!.name,
                completedAt: savedProgress.completedAt,
            };
        }
    }

    let lastCompleted: ResolvedCycleDay | null = null;
    let shouldPersist = false;
    if (fromHistory && fromSaved) {
        if (fromHistory.completedAt > fromSaved.completedAt) {
            lastCompleted = fromHistory;
            shouldPersist = true;
        } else {
            lastCompleted = fromSaved;
        }
    } else if (fromHistory) {
        lastCompleted = fromHistory;
        shouldPersist = true;
    } else if (fromSaved) {
        lastCompleted = fromSaved;
    }

    const nextDayIndex = lastCompleted
        ? (lastCompleted.dayIndex + 1) % program.days.length
        : 0;
    const nextDayName = program.days[nextDayIndex]?.name ?? "";

    return {
        lastCompleted,
        nextDayIndex,
        nextDayName,
        shouldPersist,
    };
}

export function formatShortCompletedDate(timestamp: number, now = Date.now()): string {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
    const date = new Date(timestamp);
    const current = new Date(now);
    const startOfToday = new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime();
    const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfTarget) / 86400000);
    if (diffDays === 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    if (date.getFullYear() === current.getFullYear()) {
        return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export interface BarbellPlateBreakdown {
    totalWeight: number;
    barWeight: number;
    unit: WeightUnit;
    perSideWeight: number;
    platesPerSide: number[];
    remainderPerSide: number;
    status: "below_bar" | "bar_only" | "loaded";
}

const STANDARD_BAR_WEIGHT: Record<WeightUnit, number> = {
    lb: 45,
    kg: 20,
};

const STANDARD_PLATES_HUNDREDTHS: Record<WeightUnit, readonly number[]> = {
    lb: [4500, 2500, 1000, 500, 250],
    kg: [2000, 1500, 1000, 500, 250, 125],
};

export function calculateBarbellPlates(
    totalWeight: number,
    unit: WeightUnit,
    barWeight = STANDARD_BAR_WEIGHT[unit],
): BarbellPlateBreakdown | null {
    if (!Number.isFinite(totalWeight)
        || totalWeight <= 0
        || totalWeight > 2000
        || !Number.isFinite(barWeight)
        || barWeight < 0) {
        return null;
    }

    const totalHundredths = Math.round(totalWeight * 100);
    const barHundredths = Math.round(barWeight * 100);
    if (totalHundredths < barHundredths) {
        return {
            totalWeight,
            barWeight,
            unit,
            perSideWeight: 0,
            platesPerSide: [],
            remainderPerSide: 0,
            status: "below_bar",
        };
    }
    if (totalHundredths === barHundredths) {
        return {
            totalWeight,
            barWeight,
            unit,
            perSideWeight: 0,
            platesPerSide: [],
            remainderPerSide: 0,
            status: "bar_only",
        };
    }

    const perSideHundredths = Math.round((totalHundredths - barHundredths) / 2);
    const platesPerSide: number[] = [];
    let remaining = perSideHundredths;
    for (const plate of STANDARD_PLATES_HUNDREDTHS[unit]) {
        while (remaining >= plate) {
            platesPerSide.push(plate / 100);
            remaining -= plate;
        }
    }

    return {
        totalWeight,
        barWeight,
        unit,
        perSideWeight: perSideHundredths / 100,
        platesPerSide,
        remainderPerSide: remaining / 100,
        status: "loaded",
    };
}
