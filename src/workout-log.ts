import {
    buildSetId,
    calculateWeight,
    isNonEmptyString,
    isRecord,
    isWeightUnit,
    type WeightUnit,
    type WorkoutDay,
} from "./core.js";
import { estimateOneRepMax, type SetPerformance, type StrengthTarget } from "./strength.js";

const KG_PER_LB = 0.45359237;

export interface PlannedSet extends StrengthTarget {
    id: string;
    number: number;
    phase: "Warm-up" | "Working sets" | "Back-off sets";
    percentage?: number;
    isAmrap: boolean;
}

export interface PlannedExercise {
    name: string;
    unit: WeightUnit;
    sets: PlannedSet[];
}

export interface LoggedSet extends SetPerformance {
    exercise: string;
    setId: string;
    number: number;
    warmup: boolean;
    loggedAt: number;
    unit?: WeightUnit;
    bodyweight?: boolean;
}

export interface DraftValues {
    weight: string;
    reps: string;
    rir: string;
}

export interface WorkoutSession {
    id: string;
    dayIndex: number;
    name: string;
    program: string;
    startedAt: number;
    finishedAt: number | null;
    sets: LoggedSet[];
}

export interface ActiveWorkout extends WorkoutSession {
    exerciseIndex: number;
    drafts: Record<string, DraftValues>;
}

export interface WorkoutLog {
    active: ActiveWorkout | null;
    history: WorkoutSession[];
}

export function exerciseKey(name: string): string {
    return name.trim().toLowerCase();
}

export function weightUnit(name: string, explicit?: WeightUnit): WeightUnit {
    if (explicit) return explicit;
    return /^(barbell )?bench press$/.test(exerciseKey(name)) ? "kg" : "lb";
}

export function convertWeight(weight: number, from: WeightUnit, to: WeightUnit): number {
    if (from === to || !Number.isFinite(weight)) return weight;
    return from === "lb" ? weight * KG_PER_LB : weight / KG_PER_LB;
}

export function displayWeight(pounds: number, name: string, explicit?: WeightUnit): number {
    return convertWeight(pounds, "lb", weightUnit(name, explicit));
}

function normalizeSetUnit(set: LoggedSet, targetUnit: WeightUnit): LoggedSet {
    const sourceUnit = set.unit ?? weightUnit(set.exercise);
    if (sourceUnit === targetUnit) return set;
    const converted = set.weight === 0
        ? 0
        : Math.max(0.5, Math.round(convertWeight(set.weight, sourceUnit, targetUnit) * 2) / 2);
    return {
        ...set,
        weight: converted,
        unit: targetUnit,
    };
}

export function planDay(day: WorkoutDay, dayIndex: number, maxes: ReadonlyMap<string, number>): PlannedExercise[] {
    return day.workouts.map((exercise, exerciseIndex) => {
        const unit = weightUnit(exercise.exerciseName, exercise.unit);
        const max = maxes.get(exerciseKey(exercise.exerciseName));
        const markerCount = exercise.sets.filter(set => "section" in set).length;
        const firstMarker = exercise.sets.find(set => "section" in set);
        const hasWeightedSet = exercise.sets.some(set => "reps" in set && (set.percentage ?? 0) > 0);
        // The bundled 5/3/1 files use two unnamed dividers for warm-up, main and FSL work.
        let phase: PlannedSet["phase"] = markerCount >= 2 && firstMarker && "section" in firstMarker && !firstMarker.section.trim()
            ? "Warm-up"
            : "Working sets";
        const sets: PlannedSet[] = [];
        for (const [index, set] of exercise.sets.entries()) {
            if ("section" in set) {
                const section = set.section.toLowerCase();
                if (/warm/.test(section)) phase = "Warm-up";
                else if (/back|fsl/.test(section)) phase = "Back-off sets";
                else if (!section.trim() && phase === "Working sets" && markerCount >= 2) phase = "Back-off sets";
                else phase = "Working sets";
                continue;
            }
            const percentage = set.percentage ?? 0;
            const bodyweight = exercise.bodyweight ?? (!hasWeightedSet && percentage === 0);
            const weight = bodyweight
                ? 0
                : max === undefined || percentage === 0
                    ? null
                    : calculateWeight(percentage, displayWeight(max, exercise.exerciseName, exercise.unit), 2.5);
            sets.push({
                id: buildSetId(dayIndex, exerciseIndex, index),
                number: sets.length + 1,
                phase,
                weight,
                reps: set.reps,
                maxReps: set.maxReps,
                rir: set.rir ?? (set.isAmrap ? 1 : 2),
                bodyweight,
                unit,
                percentage: set.percentage,
                isAmrap: set.isAmrap,
            });
        }
        return { name: exercise.exerciseName, unit, sets };
    });
}

export function readPerformance(values: DraftValues, allowZeroWeight = true): SetPerformance | null {
    const weight = Number(values.weight);
    const reps = Number(values.reps);
    const rir = values.rir.trim() === "" ? null : Number(values.rir);
    if (!values.weight.trim()
        || !Number.isFinite(weight)
        || (allowZeroWeight ? weight < 0 : weight <= 0)
        || weight > 2000
        || !values.reps.trim()
        || !Number.isInteger(reps)
        || reps < 1
        || reps > 100
        || (rir !== null && (!Number.isInteger(rir) || rir < 0 || rir > 10))) {
        return null;
    }
    return { weight, reps, rir };
}

function readSets(value: unknown, deduplicateSetIds = false): LoggedSet[] {
    if (!Array.isArray(value)) return [];
    const parsed: LoggedSet[] = [];
    for (const item of value) {
        if (!isRecord(item)
            || !isNonEmptyString(item.exercise)
            || !isNonEmptyString(item.setId)
            || !Number.isInteger(item.number) || Number(item.number) <= 0
            || typeof item.warmup !== "boolean"
            || typeof item.loggedAt !== "number" || !Number.isFinite(item.loggedAt)
            || typeof item.weight !== "number"
            || typeof item.reps !== "number"
            || (item.rir !== null && typeof item.rir !== "number")) {
            continue;
        }
        const performance = readPerformance({
            weight: String(item.weight),
            reps: String(item.reps),
            rir: item.rir === null ? "" : String(item.rir),
        });
        if (!performance) continue;
        const clean: LoggedSet = {
            exercise: item.exercise,
            setId: item.setId,
            number: Number(item.number),
            warmup: item.warmup,
            loggedAt: item.loggedAt,
            weight: performance.weight,
            reps: performance.reps,
            rir: performance.rir,
        };
        if (isWeightUnit(item.unit)) clean.unit = item.unit;
        if (typeof item.bodyweight === "boolean") clean.bodyweight = item.bodyweight;
        parsed.push(clean);
    }

    if (!deduplicateSetIds) return parsed;
    const byId = new Map<string, LoggedSet>();
    for (const set of parsed) {
        const existing = byId.get(set.setId);
        if (!existing || set.loggedAt >= existing.loggedAt) {
            byId.set(set.setId, set);
        }
    }
    return Array.from(byId.values());
}

function readSession(value: unknown, deduplicateSetIds = false): WorkoutSession | null {
    if (!isRecord(value)
        || !isNonEmptyString(value.id)
        || !isNonEmptyString(value.name)
        || !isNonEmptyString(value.program)
        || typeof value.startedAt !== "number" || !Number.isFinite(value.startedAt)
        || !Number.isInteger(value.dayIndex) || Number(value.dayIndex) < 0
        || (value.finishedAt !== null && (typeof value.finishedAt !== "number" || !Number.isFinite(value.finishedAt)))) {
        return null;
    }
    return {
        id: value.id,
        dayIndex: Number(value.dayIndex),
        name: value.name,
        program: value.program,
        startedAt: value.startedAt,
        finishedAt: value.finishedAt,
        sets: readSets(value.sets, deduplicateSetIds),
    };
}

export function parseWorkoutLogData(data: unknown): WorkoutLog {
    if (!isRecord(data)) return { active: null, history: [] };

    const seenIds = new Set<string>();
    const history: WorkoutSession[] = [];
    if (Array.isArray(data.history)) {
        for (const entry of data.history) {
            const session = readSession(entry, true);
            if (!session || session.finishedAt === null || seenIds.has(session.id)) continue;
            seenIds.add(session.id);
            history.push(session);
        }
        history.sort((a, b) => b.startedAt - a.startedAt);
    }

    const session = readSession(data.active, true);
    if (session && session.finishedAt === null && isRecord(data.active)) {
        const drafts: Record<string, DraftValues> = {};
        if (isRecord(data.active.drafts)) {
            for (const [id, draft] of Object.entries(data.active.drafts)) {
                if (/^day\d+-workout\d+-set\d+$/.test(id) && isRecord(draft)
                    && typeof draft.weight === "string" && typeof draft.reps === "string" && typeof draft.rir === "string") {
                    drafts[id] = { weight: draft.weight, reps: draft.reps, rir: draft.rir };
                }
            }
        }
        const exerciseIndex = Number.isInteger(data.active.exerciseIndex) ? Math.max(0, Number(data.active.exerciseIndex)) : 0;
        return { active: { ...session, exerciseIndex, drafts }, history };
    }
    return { active: null, history };
}

export function parseWorkoutLog(serialized: string | null): WorkoutLog {
    try {
        return parseWorkoutLogData(JSON.parse(serialized ?? "null"));
    } catch {
        // A damaged local entry should not prevent opening the tracker.
        return { active: null, history: [] };
    }
}

export function getTodayWorkingSets(
    sets: readonly LoggedSet[],
    exerciseName: string,
    targetUnit?: WeightUnit,
): LoggedSet[] {
    const key = exerciseKey(exerciseName);
    const destUnit = targetUnit ?? weightUnit(exerciseName);
    return sets
        .filter(set => exerciseKey(set.exercise) === key && !set.warmup)
        .sort((a, b) => (b.number - a.number) || (b.loggedAt - a.loggedAt))
        .map(set => normalizeSetUnit(set, destUnit));
}

export function getPriorWorkingSets(
    history: readonly WorkoutSession[],
    exerciseName: string,
    bodyweight: boolean,
    targetUnit?: WeightUnit,
): LoggedSet[] {
    const key = exerciseKey(exerciseName);
    const destUnit = targetUnit ?? weightUnit(exerciseName);
    const peaks: LoggedSet[] = [];

    for (const session of history) {
        const candidates = session.sets
            .filter(set =>
                exerciseKey(set.exercise) === key
                && !set.warmup
                && set.rir !== null
                && (bodyweight || set.weight > 0),
            )
            .map(set => normalizeSetUnit(set, destUnit));
        const first = candidates[0];
        if (!first) continue;

        let best = first;
        for (const candidate of candidates.slice(1)) {
            if (bodyweight) {
                const bestCap = best.reps + (best.rir ?? 0);
                const candCap = candidate.reps + (candidate.rir ?? 0);
                if (candidate.weight > best.weight
                    || (candidate.weight === best.weight && candCap > bestCap)
                    || (candidate.weight === best.weight && candCap === bestCap && candidate.number < best.number)) {
                    best = candidate;
                }
            } else {
                const bestE1rm = estimateOneRepMax(best) ?? 0;
                const candE1rm = estimateOneRepMax(candidate) ?? 0;
                if (candE1rm > bestE1rm + 1e-6
                    || (Math.abs(candE1rm - bestE1rm) <= 1e-6 && candidate.number < best.number)) {
                    best = candidate;
                }
            }
        }
        peaks.push(best);
        if (peaks.length >= 6) break;
    }

    return peaks;
}

export function mergeWorkoutHistory(
    existing: readonly WorkoutSession[],
    incoming: readonly WorkoutSession[],
): { history: WorkoutSession[]; added: number } {
    const byId = new Map<string, WorkoutSession>();
    for (const session of existing) {
        if (session.finishedAt !== null) byId.set(session.id, session);
    }
    let added = 0;
    for (const session of incoming) {
        if (session.finishedAt === null || byId.has(session.id)) continue;
        byId.set(session.id, session);
        added += 1;
    }
    const history = Array.from(byId.values()).sort((a, b) => b.startedAt - a.startedAt);
    return { history, added };
}
