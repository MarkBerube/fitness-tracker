import assert from "node:assert/strict";
import test from "node:test";
import {
    computeNextTickDelay,
    computeTimerState,
    formatDuration,
    formatRepTarget,
    formatSessionDuration,
    formatSetSummary,
    getCarryForwardWeight,
    getDefaultSetValues,
    getExerciseTopE1rm,
    matchesProgram,
} from "../public/assets/session.js";
import { mergeWorkoutHistory, parseWorkoutLog, planDay } from "../public/assets/workout-log.js";

test("formatDuration guards negative and non-finite inputs", () => {
    assert.equal(formatDuration(0), "0:00");
    assert.equal(formatDuration(-10), "0:00");
    assert.equal(formatDuration(Number.NaN), "0:00");
    assert.equal(formatDuration(Number.POSITIVE_INFINITY), "0:00");
    assert.equal(formatDuration(125), "2:05");
});

test("computeTimerState handles idle rest, countdown, exact ready, and overtime", () => {
    const idle = computeTimerState(1000, 0, 120, 66000);
    assert.equal(idle.elapsedText, "1:05");
    assert.equal(idle.hasRest, false);
    assert.equal(idle.restText, "—:—");
    assert.equal(idle.isRestReady, false);

    const counting = computeTimerState(1000, 10000, 120, 55000);
    assert.equal(counting.hasRest, true);
    assert.equal(counting.restText, "1:15");
    assert.equal(counting.isRestReady, false);

    const ready = computeTimerState(1000, 10000, 120, 130000);
    assert.equal(ready.isRestReady, true);
    assert.equal(ready.restText, "Ready");

    const overtime = computeTimerState(1000, 10000, 120, 142000);
    assert.equal(overtime.isRestReady, true);
    assert.equal(overtime.restOvertimeSeconds, 12);
    assert.equal(overtime.restText, "Ready +0:12");
});

test("computeNextTickDelay aligns to both elapsed and rest second boundaries", () => {
    assert.equal(computeNextTickDelay(1000, 2250), 750);
    assert.equal(computeNextTickDelay(1000, 2000), 1000);
    assert.equal(computeNextTickDelay(1000, 2980), 50);

    // Dual-clock: startedAt=1000 (next boundary at 3000 -> 600ms), lastLoggedAt=1500 (next boundary at 2500 -> 100ms)
    assert.equal(computeNextTickDelay(1000, 2400, 1500), 100);
    // Elapsed boundary sooner than rest boundary
    assert.equal(computeNextTickDelay(1000, 2900, 1500), 100);
});

test("getCarryForwardWeight prefers planned weight, then same-phase today set, then previous session", () => {
    const workingSet = {
        id: "day0-workout0-set1",
        number: 2,
        phase: "Working sets",
        weight: null,
        reps: 8,
        rir: 2,
        bodyweight: false,
        unit: "kg",
        isAmrap: false,
    };
    const warmupLogged = {
        exercise: "Barbell Bench Press",
        setId: "day0-workout0-set0",
        number: 1,
        warmup: true,
        loggedAt: 100,
        weight: 50,
        reps: 10,
        rir: null,
    };
    const prevSession = {
        exercise: "Barbell Bench Press",
        setId: "day0-workout0-set1",
        number: 2,
        warmup: false,
        loggedAt: 50,
        weight: 77.5,
        reps: 8,
        rir: 2,
    };
    // Warm-up set today should NOT overwrite working set carry-forward; falls back to previous session
    assert.equal(getCarryForwardWeight(workingSet, "Barbell Bench Press", [warmupLogged], prevSession), "77.5");

    const workingLogged = {
        exercise: "Barbell Bench Press",
        setId: "day0-workout0-set0",
        number: 1,
        warmup: false,
        loggedAt: 200,
        weight: 80,
        reps: 8,
        rir: 2,
    };
    assert.equal(getCarryForwardWeight(workingSet, "Barbell Bench Press", [warmupLogged, workingLogged], prevSession), "80");

    // Cross-unit conversion in carry-forward (180 lb -> ~81.5 kg)
    const prevLb = { ...prevSession, weight: 180, unit: "lb" };
    assert.equal(getCarryForwardWeight(workingSet, "Barbell Bench Press", [], prevLb, "kg"), "81.5");

    // Very light lb weight converts to at least 0.5 kg (never 0 for a loaded lift)
    const tinyLb = { ...prevSession, weight: 0.5, unit: "lb" };
    assert.equal(getCarryForwardWeight(workingSet, "Barbell Bench Press", [], tinyLb, "kg"), "0.5");
});

test("getCarryForwardWeight carries forward added weight on weighted bodyweight sets and defaults to 0 when fresh", () => {
    const chinSet = {
        id: "day1-workout3-set1",
        number: 2,
        phase: "Working sets",
        weight: 0,
        reps: 6,
        maxReps: 10,
        rir: 2,
        bodyweight: true,
        unit: "lb",
        isAmrap: false,
    };
    // Fresh with no prior sets defaults to "0"
    assert.equal(getCarryForwardWeight(chinSet, "Chin-Up", [], undefined, "lb"), "0");

    // Previous session weighted chin-up carries forward added weight
    const prevWeighted = {
        exercise: "Chin-Up",
        setId: "day1-workout3-set1",
        number: 2,
        warmup: false,
        loggedAt: 100,
        weight: 25,
        reps: 8,
        rir: 2,
        unit: "lb",
        bodyweight: true,
    };
    assert.equal(getCarryForwardWeight(chinSet, "Chin-Up", [], prevWeighted, "lb"), "25");

    // Today's logged added weight overrides previous session
    const todayWeighted = {
        exercise: "Chin-Up",
        setId: "day1-workout3-set0",
        number: 1,
        warmup: false,
        loggedAt: 200,
        weight: 30,
        reps: 7,
        rir: 2,
        unit: "lb",
        bodyweight: true,
    };
    assert.equal(getCarryForwardWeight(chinSet, "Chin-Up", [todayWeighted], prevWeighted, "lb"), "30");
});

test("getDefaultSetValues auto-fills weight and reps from learned recommendations while leaving RIR blank", () => {
    const set3 = {
        id: "day0-workout1-set2",
        number: 3,
        phase: "Working sets",
        weight: null,
        reps: 6,
        maxReps: 10,
        rir: 2,
        bodyweight: false,
        unit: "lb",
        isAmrap: false,
    };
    const loggedToday = [
        { exercise: "Pendulum Squat", setId: "day0-workout1-set0", number: 1, warmup: false, loggedAt: 100, weight: 135, reps: 6, rir: 2, unit: "lb" },
        { exercise: "Pendulum Squat", setId: "day0-workout1-set1", number: 2, warmup: false, loggedAt: 200, weight: 135, reps: 6, rir: 1, unit: "lb" },
    ];
    const learnedRec = {
        weight: 130,
        reps: 6,
        rir: 2,
        learned: true,
        explanation: "Adjusted for the effort you logged on your last working set today.",
        samplesToday: 2,
        samplesFromHistory: 0,
    };
    assert.deepEqual(
        getDefaultSetValues(set3, "Pendulum Squat", loggedToday, undefined, learnedRec, "lb"),
        { weight: "130", reps: "6", rir: "" },
    );

    // Without a learned recommendation, falls back to carry-forward weight and planned reps
    assert.deepEqual(
        getDefaultSetValues(set3, "Pendulum Squat", loggedToday, undefined, null, "lb"),
        { weight: "135", reps: "6", rir: "" },
    );
    assert.deepEqual(
        getDefaultSetValues(set3, "Pendulum Squat", loggedToday, undefined, { ...learnedRec, learned: false }, "lb"),
        { weight: "135", reps: "6", rir: "" },
    );
});

test("getExerciseTopE1rm computes weighted e1RM and excludes weighted bodyweight sets", () => {
    const benchSets = [
        { exercise: "Barbell Bench Press", setId: "s0", number: 1, warmup: true, loggedAt: 1, weight: 50, reps: 10, rir: null, unit: "kg" },
        { exercise: "Barbell Bench Press", setId: "s1", number: 2, warmup: false, loggedAt: 2, weight: 80, reps: 8, rir: 2, unit: "kg" },
        { exercise: "Barbell Bench Press", setId: "s2", number: 3, warmup: false, loggedAt: 3, weight: 80, reps: 6, rir: 1, unit: "kg" },
    ];
    assert.deepEqual(getExerciseTopE1rm(benchSets, "Barbell Bench Press"), { value: 107, unit: "kg" });

    // Weighted bodyweight set must not produce bogus e1RM
    const weightedChins = [
        { exercise: "Chin-Up", setId: "c1", number: 1, warmup: false, loggedAt: 1, weight: 25, reps: 8, rir: 2, unit: "lb", bodyweight: true },
    ];
    assert.equal(getExerciseTopE1rm(weightedChins, "Chin-Up"), null);

    // Legacy bodyweight set without bodyweight flag but known in program or containing weight 0
    const legacyChins = [
        { exercise: "Chin-Up", setId: "c1", number: 1, warmup: false, loggedAt: 1, weight: 25, reps: 8, rir: 2, unit: "lb" },
    ];
    assert.equal(getExerciseTopE1rm(legacyChins, "Chin-Up", true), null);

    const mixedLegacyChins = [
        { exercise: "Chin-Up", setId: "c1", number: 1, warmup: false, loggedAt: 1, weight: 0, reps: 10, rir: 2 },
        { exercise: "Chin-Up", setId: "c2", number: 2, warmup: false, loggedAt: 2, weight: 25, reps: 6, rir: 2 },
    ];
    assert.equal(getExerciseTopE1rm(mixedLegacyChins, "Chin-Up"), null);

    // Explicit fallback unit applies to legacy sets without stored unit
    const legacyExplicit = [
        { exercise: "Incline Press", setId: "i1", number: 1, warmup: false, loggedAt: 1, weight: 70, reps: 8, rir: 2 },
    ];
    assert.deepEqual(getExerciseTopE1rm(legacyExplicit, "Incline Press", false, "kg"), { value: 93, unit: "kg" });
});

test("formatRepTarget formats fixed reps, ranges, and AMRAP sets", () => {
    const base = { id: "s", number: 1, phase: "Working sets", weight: null, reps: 8, rir: 2, bodyweight: false, isAmrap: false };
    assert.equal(formatRepTarget(base), "8");
    assert.equal(formatRepTarget({ ...base, maxReps: 12 }), "8–12");
    assert.equal(formatRepTarget({ ...base, maxReps: 8 }), "8");
    assert.equal(formatRepTarget({ ...base, reps: 5, isAmrap: true }), "5+");
});

test("formatSetSummary formats bodyweight, weighted bodyweight, and persisted units cleanly", () => {
    assert.equal(formatSetSummary({ exercise: "Chin-Up", setId: "s", number: 1, warmup: false, loggedAt: 1, weight: 0, reps: 8, rir: 2, bodyweight: true }), "BW × 8");
    assert.equal(formatSetSummary({ exercise: "Chin-Up", setId: "s", number: 1, warmup: false, loggedAt: 1, weight: 25, reps: 6, rir: 2, bodyweight: true, unit: "lb" }), "BW + 25 lb × 6");
    assert.equal(formatSetSummary({ exercise: "Incline Press", setId: "s", number: 1, warmup: false, loggedAt: 1, weight: 70, reps: 8, rir: 2, unit: "kg" }), "70 kg × 8");
    assert.equal(formatSetSummary({ exercise: "Chin-Up", setId: "s", number: 1, warmup: false, loggedAt: 1, weight: 25, reps: 6, rir: 2 }, "lb", true), "BW + 25 lb × 6");
});

test("formatSessionDuration formats short, minute, and multi-hour sessions", () => {
    assert.equal(formatSessionDuration(0, 20000), "<1 min");
    assert.equal(formatSessionDuration(0, 42 * 60000), "42 min");
    assert.equal(formatSessionDuration(0, 75 * 60000), "1h 15m");
    assert.equal(formatSessionDuration(1000, null), null);
});

test("matchesProgram detects valid and orphaned sessions", () => {
    const program = {
        title: "P1",
        days: [{
            name: "Upper",
            workouts: [{
                exerciseName: "Bench Press",
                sets: [{ reps: 8, isAmrap: false }],
            }],
        }],
    };
    const plans = program.days.map((day, i) => planDay(day, i, new Map()));
    const valid = {
        id: "a1",
        dayIndex: 0,
        name: "Upper",
        program: "P1",
        startedAt: 100,
        finishedAt: null,
        exerciseIndex: 0,
        drafts: {},
        sets: [{ exercise: "Bench Press", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 110, weight: 80, reps: 8, rir: 2 }],
    };
    assert.equal(matchesProgram(valid, program, plans), true);
    assert.equal(matchesProgram({ ...valid, program: "Old Program" }, program, plans), false);
    assert.equal(matchesProgram({ ...valid, sets: [{ ...valid.sets[0], setId: "day0-workout0-set99" }] }, program, plans), false);
});

test("parseWorkoutLog strips extra fields, rejects blank ids, deduplicates active and history setIds, and sorts history", () => {
    const raw = JSON.stringify({
        active: {
            id: "act-1",
            dayIndex: 0,
            name: "Day 1",
            program: "P1",
            startedAt: 1000,
            finishedAt: null,
            exerciseIndex: 0,
            drafts: {},
            sets: [
                { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 10, weight: 100, reps: 5, rir: 2, injected: "evil" },
                { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 20, weight: 105, reps: 5, rir: 1, extra: true },
                { exercise: "", setId: "day0-workout0-set1", number: 2, warmup: false, loggedAt: 30, weight: 100, reps: 5, rir: 2 },
            ],
        },
        history: [
            {
                id: "h1",
                dayIndex: 0,
                name: "Older",
                program: "P1",
                startedAt: 100,
                finishedAt: 200,
                sets: [
                    { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 110, weight: 95, reps: 5, rir: 2 },
                    { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 120, weight: 100, reps: 5, rir: 2 },
                ],
            },
            { id: "h2", dayIndex: 0, name: "Newer", program: "P1", startedAt: 500, finishedAt: 600, sets: [] },
            { id: "h1", dayIndex: 0, name: "Dup", program: "P1", startedAt: 100, finishedAt: 200, sets: [] },
            { id: "   ", dayIndex: 0, name: "BlankId", program: "P1", startedAt: 900, finishedAt: 950, sets: [] },
        ],
    });

    const parsed = parseWorkoutLog(raw);
    assert.equal(parsed.active?.sets.length, 1);
    assert.equal(parsed.active?.sets[0].weight, 105);
    assert.equal("extra" in parsed.active.sets[0], false);
    assert.deepEqual(parsed.history.map(s => s.id), ["h2", "h1"]);
    assert.equal(parsed.history[1].sets.length, 1);
    assert.equal(parsed.history[1].sets[0].weight, 100);
});

test("mergeWorkoutHistory deduplicates by id and keeps newest-first ordering", () => {
    const existing = [
        { id: "s2", dayIndex: 0, name: "B", program: "P", startedAt: 200, finishedAt: 250, sets: [] },
    ];
    const incoming = [
        { id: "s1", dayIndex: 0, name: "A", program: "P", startedAt: 100, finishedAt: 150, sets: [] },
        { id: "s2", dayIndex: 0, name: "B-dup", program: "P", startedAt: 200, finishedAt: 250, sets: [] },
        { id: "s3", dayIndex: 0, name: "C", program: "P", startedAt: 300, finishedAt: 350, sets: [] },
    ];
    const merged = mergeWorkoutHistory(existing, incoming);
    assert.equal(merged.added, 2);
    assert.deepEqual(merged.history.map(s => s.id), ["s3", "s2", "s1"]);
    assert.equal(merged.history[1].name, "B");
});
