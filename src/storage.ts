import {
    isNonEmptyString,
    isRecord,
    parseTrainingMaxFile,
    parseWorkoutProgram,
    type TrainingMax,
    type WorkoutProgram,
} from "./core.js";
import { parseWorkoutLogData, type ActiveWorkout, type WorkoutLog, type WorkoutSession } from "./workout-log.js";

export const STORAGE_KEY = "fitness-tracker-v10-workout-log-v1";
export const CORRUPTED_BACKUP_KEY = `${STORAGE_KEY}:corrupted-backup`;
export const REST_PREF_KEY = "fitness-tracker-rest-seconds-v1";
export const PROGRAM_CACHE_KEY = "fitness-tracker-program-cache-v1";
export const CYCLE_PROGRESS_KEY = "fitness-tracker-cycle-progress-v1";
export const CYCLE_COOKIE_NAME = "ft_last_cycle";
export const CYCLE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
export const DEFAULT_REST_SECONDS = 120;
export const MIN_REST_SECONDS = 15;
export const MAX_REST_SECONDS = 600;
export const MAX_BACKUP_IMPORT_BYTES = 5 * 1024 * 1024;

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export interface CookieStoreLike {
    read(): string;
    write(cookie: string): void;
}

export interface CycleProgress {
    program: string;
    dayIndex: number;
    dayName: string;
    completedAt: number;
}

export type LoadLogStatus = "empty" | "ok" | "corrupted" | "unavailable";

export interface LoadLogResult {
    log: WorkoutLog;
    raw: string | null;
    status: LoadLogStatus;
    backedUp: boolean;
}

export type SaveLogResult =
    | { ok: true; raw: string }
    | { ok: false; reason: "conflict"; currentRaw: string | null }
    | { ok: false; reason: "quota" | "unavailable" };

export interface CachedProgramData {
    program: WorkoutProgram;
    trainingMaxes: TrainingMax[];
}

export type FetchOutcome =
    | { ok: true; value: unknown }
    | { ok: false; error: unknown };

export type BootResolution =
    | {
        ok: true;
        program: WorkoutProgram;
        trainingMaxes: TrainingMax[];
        bootNotice?: string;
        shouldCache: boolean;
    }
    | {
        ok: false;
        message: string;
    };

export type BackupImportResult =
    | { ok: true; history: WorkoutSession[]; active: ActiveWorkout | null }
    | { ok: false; reason: "too_large" | "invalid_json" | "invalid_format" | "empty"; message: string };

export function getBrowserStorage(): StorageLike | null {
    try {
        return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
        return null;
    }
}

export function getBrowserCookieStore(): CookieStoreLike | null {
    try {
        if (typeof document === "undefined") return null;
        const secure = typeof location !== "undefined" && location.protocol === "https:";
        return {
            read: () => document.cookie,
            write: (cookie: string) => {
                document.cookie = secure ? `${cookie}; Secure` : cookie;
            },
        };
    } catch {
        return null;
    }
}

function parseCycleProgressValue(raw: string | null): CycleProgress | null {
    if (!raw || !raw.trim()) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!isRecord(parsed)) return null;
    const program = parsed.p ?? parsed.program;
    const dayIndex = parsed.i ?? parsed.dayIndex;
    const dayName = parsed.n ?? parsed.dayName;
    const completedAt = parsed.t ?? parsed.completedAt;
    if (!isNonEmptyString(program)
        || !isNonEmptyString(dayName)
        || !Number.isInteger(dayIndex)
        || Number(dayIndex) < 0
        || typeof completedAt !== "number"
        || !Number.isFinite(completedAt)
        || completedAt <= 0) {
        return null;
    }
    return {
        program: program.trim(),
        dayIndex: Number(dayIndex),
        dayName: dayName.trim(),
        completedAt,
    };
}

function serializeCycleProgress(progress: CycleProgress): string {
    return JSON.stringify({
        p: progress.program,
        i: progress.dayIndex,
        n: progress.dayName,
        t: progress.completedAt,
    });
}

function readCookieValue(cookieHeader: string, name: string): string | null {
    const prefix = `${name}=`;
    for (const part of cookieHeader.split(";")) {
        const trimmed = part.trim();
        if (!trimmed.startsWith(prefix)) continue;
        const encoded = trimmed.slice(prefix.length);
        try {
            return decodeURIComponent(encoded);
        } catch {
            return null;
        }
    }
    return null;
}

export function loadCycleProgress(
    storage: StorageLike | null,
    cookies: CookieStoreLike | null = null,
): CycleProgress | null {
    let fromStorage: CycleProgress | null = null;
    if (storage) {
        try {
            fromStorage = parseCycleProgressValue(storage.getItem(CYCLE_PROGRESS_KEY));
        } catch {
            fromStorage = null;
        }
    }

    let fromCookie: CycleProgress | null = null;
    if (cookies) {
        try {
            const cookieRaw = readCookieValue(cookies.read(), CYCLE_COOKIE_NAME);
            fromCookie = parseCycleProgressValue(cookieRaw);
        } catch {
            fromCookie = null;
        }
    }

    if (fromStorage && fromCookie) {
        return fromCookie.completedAt > fromStorage.completedAt ? fromCookie : fromStorage;
    }
    return fromStorage ?? fromCookie;
}

export function saveCycleProgress(
    storage: StorageLike | null,
    cookies: CookieStoreLike | null,
    progress: CycleProgress,
): boolean {
    if (!isNonEmptyString(progress.program)
        || !isNonEmptyString(progress.dayName)
        || !Number.isInteger(progress.dayIndex)
        || progress.dayIndex < 0
        || !Number.isFinite(progress.completedAt)
        || progress.completedAt <= 0) {
        return false;
    }
    const serialized = serializeCycleProgress(progress);
    let wroteAny = false;

    if (storage) {
        try {
            storage.setItem(CYCLE_PROGRESS_KEY, serialized);
            wroteAny = true;
        } catch {
            // Non-critical if cookie succeeds.
        }
    }

    if (cookies) {
        try {
            const cookie = `${CYCLE_COOKIE_NAME}=${encodeURIComponent(serialized)}; path=/; max-age=${CYCLE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
            cookies.write(cookie);
            wroteAny = true;
        } catch {
            // Ignore cookie write failures if blocked.
        }
    }

    return wroteAny;
}

export function clearCycleProgress(
    storage: StorageLike | null,
    cookies: CookieStoreLike | null,
): void {
    if (storage) {
        try {
            storage.removeItem(CYCLE_PROGRESS_KEY);
        } catch {
            // Ignore cleanup errors.
        }
    }
    if (cookies) {
        try {
            cookies.write(`${CYCLE_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`);
        } catch {
            // Ignore cleanup errors.
        }
    }
}

function backupCorruptedRaw(storage: StorageLike, raw: string): boolean {
    try {
        if (storage.getItem(CORRUPTED_BACKUP_KEY) === raw) return true;
        storage.setItem(CORRUPTED_BACKUP_KEY, raw);
        return true;
    } catch {
        return false;
    }
}

export function isQuotaError(error: unknown): boolean {
    if (error instanceof Error) {
        if (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED") {
            return true;
        }
    }
    if (isRecord(error)) {
        if (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED") {
            return true;
        }
        if (error.code === 22 || error.code === 1014) {
            return true;
        }
    }
    return false;
}

function isStructurallyValidLogRecord(data: Record<string, unknown>): boolean {
    if ("history" in data && data.history !== undefined && !Array.isArray(data.history)) {
        return false;
    }
    if ("active" in data && data.active !== undefined && data.active !== null && !isRecord(data.active)) {
        return false;
    }
    return true;
}

export function loadStoredLog(storage: StorageLike | null): LoadLogResult {
    if (!storage) {
        return { log: { active: null, history: [] }, raw: null, status: "unavailable", backedUp: false };
    }

    let raw: string | null;
    try {
        raw = storage.getItem(STORAGE_KEY);
    } catch {
        return { log: { active: null, history: [] }, raw: null, status: "unavailable", backedUp: false };
    }

    if (raw === null || raw.trim() === "") {
        return { log: { active: null, history: [] }, raw, status: "empty", backedUp: false };
    }

    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(raw);
    } catch {
        const backedUp = backupCorruptedRaw(storage, raw);
        return { log: { active: null, history: [] }, raw, status: "corrupted", backedUp };
    }

    if (!isRecord(parsedJson) || !isStructurallyValidLogRecord(parsedJson)) {
        const backedUp = backupCorruptedRaw(storage, raw);
        return { log: { active: null, history: [] }, raw, status: "corrupted", backedUp };
    }

    return { log: parseWorkoutLogData(parsedJson), raw, status: "ok", backedUp: false };
}

export function saveStoredLog(
    storage: StorageLike | null,
    log: WorkoutLog,
    expectedRaw: string | null,
): SaveLogResult {
    if (!storage) return { ok: false, reason: "unavailable" };

    let currentRaw: string | null;
    try {
        currentRaw = storage.getItem(STORAGE_KEY);
    } catch {
        return { ok: false, reason: "unavailable" };
    }

    if (currentRaw !== expectedRaw) {
        return { ok: false, reason: "conflict", currentRaw };
    }

    try {
        const serialized = JSON.stringify(log);
        storage.setItem(STORAGE_KEY, serialized);
        return { ok: true, raw: serialized };
    } catch (error) {
        return { ok: false, reason: isQuotaError(error) ? "quota" : "unavailable" };
    }
}

export function clampRestSeconds(seconds: number): number {
    if (!Number.isFinite(seconds)) return DEFAULT_REST_SECONDS;
    return Math.min(MAX_REST_SECONDS, Math.max(MIN_REST_SECONDS, Math.round(seconds)));
}

export function loadRestSeconds(storage: StorageLike | null): number {
    if (!storage) return DEFAULT_REST_SECONDS;
    try {
        const raw = storage.getItem(REST_PREF_KEY);
        if (!raw) return DEFAULT_REST_SECONDS;
        const parsed = Number.parseInt(raw, 10);
        return Number.isFinite(parsed) && parsed >= MIN_REST_SECONDS && parsed <= MAX_REST_SECONDS
            ? parsed
            : DEFAULT_REST_SECONDS;
    } catch {
        return DEFAULT_REST_SECONDS;
    }
}

export function saveRestSeconds(storage: StorageLike | null, seconds: number): number {
    const clamped = clampRestSeconds(seconds);
    if (!storage) return clamped;
    try {
        storage.setItem(REST_PREF_KEY, String(clamped));
    } catch {
        // Non-critical preference write failure should not interrupt training.
    }
    return clamped;
}

export function loadCachedProgram(storage: StorageLike | null): CachedProgramData | null {
    if (!storage) return null;
    try {
        const raw = storage.getItem(PROGRAM_CACHE_KEY);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed)) return null;
        const program = parseWorkoutProgram(parsed.program);
        const maxes = parseTrainingMaxFile({ exercises: parsed.trainingMaxes });
        return { program, trainingMaxes: maxes.exercises };
    } catch {
        return null;
    }
}

export function saveCachedProgram(
    storage: StorageLike | null,
    program: WorkoutProgram,
    trainingMaxes: readonly TrainingMax[],
): boolean {
    if (!storage) return false;
    try {
        storage.setItem(PROGRAM_CACHE_KEY, JSON.stringify({
            program,
            trainingMaxes,
            cachedAt: Date.now(),
        }));
        return true;
    } catch {
        return false;
    }
}

export function resolveBootData(
    programOutcome: FetchOutcome,
    maxesOutcome: FetchOutcome,
    cached: CachedProgramData | null,
): BootResolution {
    if (programOutcome.ok) {
        try {
            const program = parseWorkoutProgram(programOutcome.value);
            const fallbackMaxes = cached?.trainingMaxes ?? [];
            let trainingMaxes: TrainingMax[];
            let bootNotice: string | undefined;

            if (maxesOutcome.ok) {
                try {
                    trainingMaxes = parseTrainingMaxFile(maxesOutcome.value).exercises;
                } catch {
                    trainingMaxes = fallbackMaxes;
                    bootNotice = fallbackMaxes.length > 0
                        ? "Training maxes could not be parsed; using cached training maxes."
                        : "Training maxes could not be parsed; continuing with program defaults.";
                }
            } else {
                trainingMaxes = fallbackMaxes;
                bootNotice = fallbackMaxes.length > 0
                    ? "Could not load training maxes; using cached training maxes."
                    : "Could not load training maxes; continuing with program defaults.";
            }

            return {
                ok: true,
                program,
                trainingMaxes,
                bootNotice,
                shouldCache: true,
            };
        } catch (error) {
            if (cached) {
                return {
                    ok: true,
                    program: cached.program,
                    trainingMaxes: cached.trainingMaxes,
                    bootNotice: "Program file was invalid. Loaded your last cached program.",
                    shouldCache: false,
                };
            }
            return {
                ok: false,
                message: error instanceof Error ? error.message : "The workout program data is invalid.",
            };
        }
    }

    if (cached) {
        return {
            ok: true,
            program: cached.program,
            trainingMaxes: cached.trainingMaxes,
            bootNotice: "Offline mode: using your cached workout program.",
            shouldCache: false,
        };
    }

    return {
        ok: false,
        message: programOutcome.error instanceof Error
            ? programOutcome.error.message
            : "The workout program could not be loaded.",
    };
}

export function parseBackupImport(text: string, maxBytes = MAX_BACKUP_IMPORT_BYTES): BackupImportResult {
    const byteLength = new TextEncoder().encode(text).byteLength;
    if (byteLength > maxBytes) {
        return {
            ok: false,
            reason: "too_large",
            message: "That backup file is too large to import.",
        };
    }

    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(text);
    } catch {
        return {
            ok: false,
            reason: "invalid_json",
            message: "That file is not valid JSON.",
        };
    }

    if (!isRecord(parsedJson) || !Array.isArray(parsedJson.history)) {
        return {
            ok: false,
            reason: "invalid_format",
            message: "That file is not a Fitness Tracker backup.",
        };
    }

    const log = parseWorkoutLogData(parsedJson);
    if (log.history.length === 0 && !log.active) {
        return {
            ok: false,
            reason: "empty",
            message: "No workouts found in that backup file.",
        };
    }

    return { ok: true, history: log.history, active: log.active };
}
