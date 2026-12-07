import { buildSetId, calculateWeight, type WorkoutDay } from "./core.js";
import type { SetPerformance, StrengthTarget } from "./strength.js";

export interface PlannedSet extends StrengthTarget {
    id: string;
    number: number;
    phase: "Warm-up" | "Working sets" | "Back-off sets";
    percentage?: number;
    isAmrap: boolean;
}

export interface LoggedSet extends SetPerformance {
    exercise: string;
    setId: string;
    number: number;
    warmup: boolean;
    loggedAt: number;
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

export function weightUnit(name: string): "kg" | "lb" {
    return /^(barbell )?bench press$/.test(exerciseKey(name)) ? "kg" : "lb";
}

export function displayWeight(pounds: number, name: string): number {
    return weightUnit(name) === "kg" ? pounds * 0.45359237 : pounds;
}

export function planDay(day: WorkoutDay, dayIndex: number, maxes: ReadonlyMap<string, number>) {
    return day.workouts.map((exercise, exerciseIndex) => {
        const max = maxes.get(exerciseKey(exercise.exerciseName));
        const markerCount = exercise.sets.filter(set => "section" in set).length;
        const firstMarker = exercise.sets.find(set => "section" in set);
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
            const bodyweight = exercise.bodyweight ?? percentage === 0;
            const weight = bodyweight ? 0 : max === undefined || percentage === 0 ? null : calculateWeight(percentage, displayWeight(max, exercise.exerciseName));
            sets.push({
                id: buildSetId(dayIndex, exerciseIndex, index), number: sets.length + 1, phase,
                weight, reps: set.reps, maxReps: set.maxReps, rir: set.rir ?? (set.isAmrap ? 1 : 2), bodyweight,
                unit: weightUnit(exercise.exerciseName),
                percentage: set.percentage, isAmrap: set.isAmrap,
            });
        }
        return { name: exercise.exerciseName, sets };
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readPerformance(values: DraftValues): SetPerformance | null {
    const weight = Number(values.weight);
    const reps = Number(values.reps);
    const rir = values.rir.trim() === "" ? null : Number(values.rir);
    if (!values.weight.trim() || !Number.isFinite(weight) || weight < 0 || weight > 2000
        || !Number.isInteger(reps) || reps < 1 || reps > 100
        || (rir !== null && (!Number.isInteger(rir) || rir < 0 || rir > 10))) return null;
    return { weight, reps, rir };
}

function readSets(value: unknown): LoggedSet[] {
    if (!Array.isArray(value)) return [];
    return value.filter((set): set is LoggedSet => isRecord(set)
        && typeof set.exercise === "string" && typeof set.setId === "string"
        && Number.isInteger(set.number) && Number(set.number) > 0
        && typeof set.warmup === "boolean" && typeof set.loggedAt === "number" && Number.isFinite(set.loggedAt)
        && typeof set.weight === "number" && typeof set.reps === "number" && (set.rir === null || typeof set.rir === "number")
        && readPerformance({ weight: String(set.weight), reps: String(set.reps), rir: set.rir === null ? "" : String(set.rir) }) !== null);
}

function readSession(value: unknown): WorkoutSession | null {
    if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.program !== "string"
        || typeof value.startedAt !== "number" || !Number.isFinite(value.startedAt)
        || !Number.isInteger(value.dayIndex) || Number(value.dayIndex) < 0
        || (value.finishedAt !== null && (typeof value.finishedAt !== "number" || !Number.isFinite(value.finishedAt)))) return null;
    return {
        id: value.id, dayIndex: Number(value.dayIndex), name: value.name, program: value.program,
        startedAt: value.startedAt, finishedAt: value.finishedAt, sets: readSets(value.sets),
    };
}

export function parseWorkoutLog(serialized: string | null): WorkoutLog {
    try {
        const data: unknown = JSON.parse(serialized ?? "null");
        if (isRecord(data)) {
            const history = Array.isArray(data.history)
                ? data.history.map(readSession).filter((session): session is WorkoutSession => session !== null && session.finishedAt !== null)
                : [];
            const session = readSession(data.active);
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
    } catch {
        // A damaged local entry should not prevent opening the tracker.
    }
    return { active: null, history: [] };
}
