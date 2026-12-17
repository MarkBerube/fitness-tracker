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
const LOADABLE_BODYWEIGHT_PATTERN = /\b(chin[- ]?ups?|pull[- ]?ups?|dips?|push[- ]?ups?|inverted rows?|muscle[- ]?ups?|back extensions?|hyperextensions?)\b/i;
const DELOAD_DAY_PATTERN = /\bdeload\b/i;

export function buildRepBand(reps: number, maxReps?: number): string {
    return `${reps}-${maxReps ?? Math.min(100, reps + 2)}`;
}

export function isLoadableBodyweightExercise(name: string, explicit?: boolean): boolean {
    if (explicit !== undefined) return explicit;
    return LOADABLE_BODYWEIGHT_PATTERN.test(name);
}

export function isDeloadSessionName(name: string): boolean {
    return DELOAD_DAY_PATTERN.test(name);
}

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
    plateHelper?: boolean;
    historyAliases?: string[];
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
    targetReps?: number;
    targetMaxReps?: number;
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
    extraSets?: Record<string, number>;
}

export interface WorkoutLog {
    active: ActiveWorkout | null;
    history: WorkoutSession[];
}

export function exerciseKey(name: string): string {
    return name.trim().toLowerCase();
}

export function buildExerciseKeySet(name: string, aliases?: readonly string[]): Set<string> {
    const keys = new Set<string>([exerciseKey(name)]);
    if (aliases) {
        for (const alias of aliases) {
            const key = exerciseKey(alias);
            if (key) keys.add(key);
        }
    }
    return keys;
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
    const isDeload = isDeloadSessionName(day.name);
    return day.workouts.map((exercise, exerciseIndex) => {
        const unit = weightUnit(exercise.exerciseName, exercise.unit);
        let max = maxes.get(exerciseKey(exercise.exerciseName));
        if (max === undefined && exercise.historyAliases) {
            for (const alias of exercise.historyAliases) {
                const aliasMax = maxes.get(exerciseKey(alias));
                if (aliasMax !== undefined) {
                    max = aliasMax;
                    break;
                }
            }
        }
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
            const loadable = bodyweight ? isLoadableBodyweightExercise(exercise.exerciseName, exercise.loadable) : true;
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
                loadable,
                unit,
                increment: exercise.increment,
                exerciseName: exercise.exerciseName,
                isDeload,
                repBand: buildRepBand(set.reps, set.maxReps),
                percentage: set.percentage,
                isAmrap: set.isAmrap,
            });
        }
        return {
            name: exercise.exerciseName,
            unit,
            ...(exercise.plateHelper ? { plateHelper: true } : {}),
            ...(exercise.historyAliases?.length ? { historyAliases: exercise.historyAliases } : {}),
            sets,
        };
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
        if (Number.isInteger(item.targetReps) && Number(item.targetReps) >= 1 && Number(item.targetReps) <= 100) {
            clean.targetReps = Number(item.targetReps);
            if (Number.isInteger(item.targetMaxReps)
                && Number(item.targetMaxReps) >= clean.targetReps
                && Number(item.targetMaxReps) <= 100) {
                clean.targetMaxReps = Number(item.targetMaxReps);
            }
        }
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
                if (/^day\d+-workout\d+-(set|extra)\d+$/.test(id) && isRecord(draft)
                    && typeof draft.weight === "string" && typeof draft.reps === "string" && typeof draft.rir === "string") {
                    drafts[id] = { weight: draft.weight, reps: draft.reps, rir: draft.rir };
                }
            }
        }
        const extraSets: Record<string, number> = {};
        if (isRecord(data.active.extraSets)) {
            for (const [key, count] of Object.entries(data.active.extraSets)) {
                if (/^\d+$/.test(key) && Number.isInteger(count) && Number(count) > 0 && Number(count) <= 20) {
                    extraSets[key] = Number(count);
                }
            }
        }
        const exerciseIndex = Number.isInteger(data.active.exerciseIndex) ? Math.max(0, Number(data.active.exerciseIndex)) : 0;
        const active: ActiveWorkout = {
            ...session,
            exerciseIndex,
            drafts,
            ...(Object.keys(extraSets).length > 0 ? { extraSets } : {}),
        };
        return { active, history };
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
    historyAliases?: readonly string[],
): LoggedSet[] {
    const keys = buildExerciseKeySet(exerciseName, historyAliases);
    const destUnit = targetUnit ?? weightUnit(exerciseName);
    const bwPrior = destUnit === "kg" ? 80 : 175;
    const peaks: LoggedSet[] = [];
    let hardCount = 0;

    for (const session of history) {
        const candidates = session.sets
            .filter(set =>
                keys.has(exerciseKey(set.exercise))
                && !set.warmup
                && set.rir !== null
                && (bodyweight || set.weight > 0),
            )
            .map(set => normalizeSetUnit(set, destUnit));
        if (candidates.length === 0) continue;

        // Prefer calibrated working sets (0-2 RIR) over noisy high-RIR sets when selecting a session peak.
        const hardCandidates = candidates.filter(set => (set.rir ?? 0) <= 2);
        const pool = hardCandidates.length > 0 ? hardCandidates : candidates;
        let best = pool[0]!;
        for (const candidate of pool.slice(1)) {
            if (bodyweight) {
                const bestCap = (bwPrior + best.weight) * (1 + Math.max(0, best.reps + (best.rir ?? 0) - 1) / 31);
                const candCap = (bwPrior + candidate.weight) * (1 + Math.max(0, candidate.reps + (candidate.rir ?? 0) - 1) / 31);
                if (candCap > bestCap + 1e-6
                    || (Math.abs(candCap - bestCap) <= 1e-6 && candidate.number < best.number)) {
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

        const isDeload = isDeloadSessionName(session.name);
        const peak: LoggedSet = {
            ...best,
            loggedAt: best.loggedAt || session.startedAt,
            isDeload,
            repBand: best.targetReps !== undefined ? buildRepBand(best.targetReps, best.targetMaxReps) : undefined,
        };
        peaks.push(peak);
        if (!isDeload && (best.rir ?? 0) <= 2) hardCount += 1;
        if (hardCount >= 6 || peaks.length >= 10) break;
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
