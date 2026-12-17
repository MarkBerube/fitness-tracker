import assert from "node:assert/strict";
import test from "node:test";
import {
    calculateBarbellPlates,
    computeNextTickDelay,
    computeTimerState,
    formatDuration,
    formatRepTarget,
    formatSessionDuration,
    formatSetSummary,
    formatShortCompletedDate,
    getCarryForwardWeight,
    getDefaultSetValues,
    getExerciseTopE1rm,
    getExtraSetCount,
    getSessionPlan,
    groupProgramDays,
    matchesProgram,
    pickDayInCycle,
    resolveCycleStatus,
} from "../public/assets/session.js";
import { getPriorWorkingSets, mergeWorkoutHistory, parseWorkoutLog, planDay } from "../public/assets/workout-log.js";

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

test("groupProgramDays groups multi-cycle programs and falls back for flat day lists", () => {
    const v10Days = [
        { name: "Cycle 1 · A Lower", workouts: [] },
        { name: "Cycle 1 · B Upper", workouts: [] },
        { name: "Cycle 1 · C Chest and Back", workouts: [] },
        { name: "Cycle 2 · A Lower", workouts: [] },
        { name: "Cycle 2 · B Upper", workouts: [] },
        { name: "Cycle 2 · C Chest and Back", workouts: [] },
        { name: "Deload · A Lower", workouts: [] },
    ];
    const grouped = groupProgramDays(v10Days);
    assert.equal(grouped.grouped, true);
    assert.deepEqual(grouped.groups.map(g => g.label), ["Cycle 1", "Cycle 2", "Deload"]);
    assert.deepEqual(grouped.groups[0].days.map(d => d.shortName), ["A Lower", "B Upper", "C Chest and Back"]);
    assert.equal(grouped.groups[1].days[1].index, 4);

    // Selecting a cycle prefers the up-next day in that cycle, otherwise matches shortName or slot
    assert.equal(pickDayInCycle(grouped.groups, 1, 0, 4), 4);
    assert.equal(pickDayInCycle(grouped.groups, 1, 1, null), 4);
    assert.equal(pickDayInCycle(grouped.groups, 2, 2, null), 6);

    const flat = groupProgramDays([
        { name: "Day 1", workouts: [] },
        { name: "Day 2", workouts: [] },
        { name: "Day 3", workouts: [] },
        { name: "Day 4", workouts: [] },
    ]);
    assert.equal(flat.grouped, false);
    assert.equal(flat.groups.length, 1);
    assert.deepEqual(flat.groups[0].days.map(d => d.shortName), ["Day 1", "Day 2", "Day 3", "Day 4"]);
});

test("resolveCycleStatus reconciles history and saved cycle progress and wraps after final day", () => {
    const program = {
        title: "V10 Lower Upper Chest-Back",
        days: [
            { name: "Cycle 1 · A Lower", workouts: [] },
            { name: "Cycle 1 · B Upper", workouts: [] },
            { name: "Deload · C Chest and Back", workouts: [] },
        ],
    };

    // Fresh program with no history or cookie defaults to index 0
    const fresh = resolveCycleStatus(program, [], null);
    assert.equal(fresh.lastCompleted, null);
    assert.equal(fresh.nextDayIndex, 0);
    assert.equal(fresh.shouldPersist, false);

    // Cookie-only progress advances and wraps from last day back to index 0
    const fromCookie = resolveCycleStatus(program, [], {
        program: program.title,
        dayIndex: 2,
        dayName: "Deload · C Chest and Back",
        completedAt: 1000,
    });
    assert.equal(fromCookie.lastCompleted?.dayIndex, 2);
    assert.equal(fromCookie.nextDayIndex, 0);
    assert.equal(fromCookie.nextDayName, "Cycle 1 · A Lower");
    assert.equal(fromCookie.shouldPersist, false);

    // History newer than cookie wins and requests persistence
    const history = [
        { id: "h1", dayIndex: 0, name: "Cycle 1 · A Lower", program: program.title, startedAt: 1500, finishedAt: 2000, sets: [] },
        { id: "other", dayIndex: 1, name: "Day 2", program: "Different Program", startedAt: 5000, finishedAt: 5500, sets: [] },
    ];
    const historyWins = resolveCycleStatus(program, history, {
        program: program.title,
        dayIndex: 2,
        dayName: "Deload · C Chest and Back",
        completedAt: 1000,
    });
    assert.equal(historyWins.lastCompleted?.dayIndex, 0);
    assert.equal(historyWins.nextDayIndex, 1);
    assert.equal(historyWins.shouldPersist, true);

    // Manual cookie mark newer than history wins
    const manualWins = resolveCycleStatus(program, history, {
        program: program.title,
        dayIndex: 1,
        dayName: "Cycle 1 · B Upper",
        completedAt: 3000,
    });
    assert.equal(manualWins.lastCompleted?.dayIndex, 1);
    assert.equal(manualWins.nextDayIndex, 2);
    assert.equal(manualWins.shouldPersist, false);

    // Matches by dayName even if dayIndex shifted in an updated program
    const shifted = resolveCycleStatus(program, [], {
        program: program.title,
        dayIndex: 99,
        dayName: "Cycle 1 · B Upper",
        completedAt: 3000,
    });
    assert.equal(shifted.lastCompleted?.dayIndex, 1);
    assert.equal(shifted.nextDayIndex, 2);
});

test("formatShortCompletedDate formats today, yesterday, and older dates", () => {
    const now = new Date(2026, 11, 8, 18, 0, 0).getTime();
    assert.equal(formatShortCompletedDate(new Date(2026, 11, 8, 9, 0, 0).getTime(), now), "Today");
    assert.equal(formatShortCompletedDate(new Date(2026, 11, 7, 20, 0, 0).getTime(), now), "Yesterday");
    assert.ok(formatShortCompletedDate(new Date(2026, 11, 4, 12, 0, 0).getTime(), now).length > 0);
    assert.equal(formatShortCompletedDate(0, now), "");
});

test("supports adding extra sets during an active workout with persistence and matchesProgram compatibility", () => {
    const program = {
        title: "P1",
        days: [{
            name: "Upper",
            workouts: [{
                exerciseName: "Chin-Up",
                bodyweight: true,
                sets: [
                    { reps: 3, maxReps: 5, rir: 2, isAmrap: false },
                    { reps: 3, maxReps: 5, rir: 2, isAmrap: false },
                ],
            }],
        }],
    };
    const plans = program.days.map((day, i) => planDay(day, i, new Map()));
    const session = {
        id: "act-extra",
        dayIndex: 0,
        name: "Upper",
        program: "P1",
        startedAt: 100,
        finishedAt: null,
        exerciseIndex: 0,
        extraSets: { "0": 2 },
        drafts: { "day0-workout0-extra1": { weight: "25", reps: "4", rir: "2" } },
        sets: [
            { exercise: "Chin-Up", setId: "day0-workout0-extra0", number: 3, warmup: false, loggedAt: 120, weight: 25, reps: 4, rir: 2, bodyweight: true, unit: "lb" },
        ],
    };

    assert.equal(getExtraSetCount(session, 0, "Chin-Up"), 2);
    const expanded = getSessionPlan(plans[0], session);
    assert.equal(expanded[0].sets.length, 4);
    assert.equal(expanded[0].sets[2].id, "day0-workout0-extra0");
    assert.equal(expanded[0].sets[2].number, 3);
    assert.equal(expanded[0].sets[3].id, "day0-workout0-extra1");
    assert.equal(expanded[0].sets[3].number, 4);
    assert.equal(matchesProgram(session, program, plans), true);

    // Persists and validates extraSets and extra-set drafts through parseWorkoutLog
    const restored = parseWorkoutLog(JSON.stringify({
        active: { ...session, extraSets: { "0": 2, bad: 5, "1": 0, "2": 99 } },
        history: [],
    }));
    assert.deepEqual(restored.active?.extraSets, { "0": 2 });
    assert.deepEqual(restored.active?.drafts["day0-workout0-extra1"], { weight: "25", reps: "4", rir: "2" });
});

test("calculateBarbellPlates breaks down lb and kg barbell loads per side", () => {
    assert.deepEqual(calculateBarbellPlates(135, "lb"), {
        totalWeight: 135,
        barWeight: 45,
        unit: "lb",
        perSideWeight: 45,
        platesPerSide: [45],
        remainderPerSide: 0,
        status: "loaded",
    });
    assert.deepEqual(calculateBarbellPlates(70, "lb"), {
        totalWeight: 70,
        barWeight: 45,
        unit: "lb",
        perSideWeight: 12.5,
        platesPerSide: [10, 2.5],
        remainderPerSide: 0,
        status: "loaded",
    });
    assert.deepEqual(calculateBarbellPlates(225, "lb")?.platesPerSide, [45, 45]);
    assert.equal(calculateBarbellPlates(45, "lb")?.status, "bar_only");
    assert.equal(calculateBarbellPlates(30, "lb")?.status, "below_bar");

    const odd = calculateBarbellPlates(137, "lb");
    assert.equal(odd?.perSideWeight, 46);
    assert.deepEqual(odd?.platesPerSide, [45]);
    assert.equal(odd?.remainderPerSide, 1);

    const benchKg = calculateBarbellPlates(77.5, "kg");
    assert.equal(benchKg?.barWeight, 20);
    assert.equal(benchKg?.perSideWeight, 28.75);
    assert.deepEqual(benchKg?.platesPerSide, [20, 5, 2.5, 1.25]);
    assert.equal(benchKg?.remainderPerSide, 0);
    assert.equal(calculateBarbellPlates(20, "kg")?.status, "bar_only");
    assert.equal(calculateBarbellPlates(15, "kg")?.status, "below_bar");

    assert.equal(calculateBarbellPlates(0, "lb"), null);
    assert.equal(calculateBarbellPlates(-10, "lb"), null);
    assert.equal(calculateBarbellPlates(Number.NaN, "kg"), null);
});

test("getPriorWorkingSets and planDay inherit history across exercise aliases", () => {
    const planned = planDay({
        name: "Cycle 1 · A Lower",
        workouts: [{
            exerciseName: "Barbell Squat",
            bodyweight: false,
            plateHelper: true,
            historyAliases: ["Pendulum Squat"],
            sets: [{ reps: 6, maxReps: 10, rir: 2, isAmrap: false }],
        }],
    }, 0, new Map());

    assert.equal(planned[0].plateHelper, true);
    assert.deepEqual(planned[0].historyAliases, ["Pendulum Squat"]);

    const history = [
        {
            id: "s2",
            dayIndex: 0,
            name: "Cycle 1 · A Lower",
            program: "V10",
            startedAt: 2000,
            finishedAt: 2500,
            sets: [
                { exercise: "Barbell Squat", setId: "day0-workout1-set0", number: 1, warmup: false, loggedAt: 2100, weight: 185, reps: 8, rir: 2, unit: "lb" },
            ],
        },
        {
            id: "s1",
            dayIndex: 0,
            name: "Cycle 1 · A Lower",
            program: "V10",
            startedAt: 1000,
            finishedAt: 1500,
            sets: [
                { exercise: "Pendulum Squat", setId: "day0-workout1-set0", number: 1, warmup: false, loggedAt: 1100, weight: 165, reps: 8, rir: 2, unit: "lb" },
                { exercise: "Standing Pin-Loaded Hamstring Curl", setId: "day0-workout2-set0", number: 1, warmup: false, loggedAt: 1200, weight: 90, reps: 12, rir: 2, unit: "lb" },
            ],
        },
    ];

    const squatPrior = getPriorWorkingSets(history, "Barbell Squat", false, "lb", ["Pendulum Squat"]);
    assert.deepEqual(squatPrior.map(s => [s.exercise, s.weight]), [
        ["Barbell Squat", 185],
        ["Pendulum Squat", 165],
    ]);

    const hamPrior = getPriorWorkingSets(history, "Cable Hamstring Curl", false, "lb", ["Standing Pin-Loaded Hamstring Curl"]);
    assert.deepEqual(hamPrior.map(s => [s.exercise, s.weight]), [
        ["Standing Pin-Loaded Hamstring Curl", 90],
    ]);
});
