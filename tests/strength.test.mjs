import assert from "node:assert/strict";
import test from "node:test";
import { estimateOneRepMax, recommendSet } from "../public/assets/strength.js";
import {
    convertWeight,
    getPriorWorkingSets,
    getTodayWorkingSets,
    parseWorkoutLog,
    planDay,
    readPerformance,
    weightUnit,
} from "../public/assets/workout-log.js";
import { parseWorkoutProgram } from "../public/assets/core.js";
import { readFile } from "node:fs/promises";

const target = { weight: 100, reps: 5, rir: 2, bodyweight: false };

test("loads the V10 cycles in order with kg bench and lb accessories", async () => {
    const data = parseWorkoutProgram(JSON.parse(await readFile(new URL("../workouts/current.json", import.meta.url), "utf8")));
    assert.equal(data.days.length, 12);
    assert.match(data.days[9].name, /^Deload/);
    const upper = planDay(data.days[1], 1, new Map());
    const bench = upper.find(exercise => exercise.name === "Barbell Bench Press");
    assert.equal(bench.sets.length, 3);
    assert.deepEqual([bench.sets[0].weight, bench.sets[0].unit, bench.sets[0].reps, bench.sets[0].maxReps, bench.sets[0].rir], [null, "kg", 6, 10, 2]);
    const thirdCycle = planDay(data.days[7], 7, new Map()).find(exercise => exercise.name === bench.name);
    assert.equal(thirdCycle.sets[2].rir, 0);
    assert.equal(weightUnit("Seated Plate-Loaded Machine Chest Press"), "lb");
    const chins = upper.find(exercise => exercise.name === "Chin-Up");
    assert.equal(chins.sets.length, 6);
    assert.deepEqual([chins.sets[0].weight, chins.sets[0].reps, chins.sets[0].maxReps, chins.sets[0].rir], [0, 3, 5, 2]);
    assert.ok(upper.some(exercise => exercise.name === "Cable Lateral Raise"));
    assert.ok(!upper.some(exercise => /dumbbell lateral raise/i.test(exercise.name)));
});

test("keeps the program target until there is a working set with actual RIR", () => {
    const result = recommendSet(target, [{ weight: 100, reps: 5, rir: null }]);
    assert.equal(result.learned, false);
    assert.equal(result.weight, 100);
});

test("adjusts the load up or down when the last weight cannot support the desired rep range", () => {
    const easy = recommendSet(target, [{ weight: 100, reps: 8, rir: 4 }]);
    const hard = recommendSet(target, [{ weight: 100, reps: 3, rir: 0 }]);
    assert.ok(easy.weight > target.weight);
    assert.ok(hard.weight < target.weight);
    assert.equal(easy.reps, 5);
    assert.equal(easy.rir, 2);
});

test("changes loaded reps at the same weight using completed working sets", () => {
    const easy = recommendSet(target, [{ weight: 100, reps: 5, rir: 4 }]);
    assert.deepEqual([easy.weight, easy.reps, easy.samplesFromHistory], [100, 7, 1]);
    // After a 0-RIR failure set followed by an unrated set, fatigue reduces load/reps safely
    const today = recommendSet(target, [{ weight: 100, reps: 5, rir: 4 }], [
        { weight: 100, reps: 5, rir: null },
        { weight: 100, reps: 5, rir: 0 },
    ]);
    assert.equal(today.samplesToday, 1);
    assert.equal(today.samplesFromHistory, 1);
    assert.ok(today.weight < 100 || today.reps <= 3);
    const progressed = recommendSet(target, [{ weight: 100, reps: 7, rir: 2 }]);
    assert.ok(progressed.weight > 100);
});

test("caps a suggestion after a harder set in the current workout", () => {
    const history = [{ weight: 105, reps: 5, rir: 3 }];
    const today = { weight: 85, reps: 4, rir: 0 };
    assert.ok(recommendSet(target, history, [today]).weight < today.weight);
    assert.ok(recommendSet(target, [], [today]).weight < today.weight);
});

test("does not bump weight after hitting maxReps at 0 RIR when target is 2 RIR", () => {
    const benchTarget = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    const failureSet = recommendSet(benchTarget, [{ weight: 80, reps: 10, rir: 0 }]);
    assert.equal(failureSet.weight, 80);
    assert.equal(failureSet.reps, 8);

    const readyToProgress = recommendSet(benchTarget, [{ weight: 80, reps: 10, rir: 2 }]);
    assert.equal(readyToProgress.weight, 82.5);
    assert.equal(readyToProgress.reps, 9);
});

test("multi-session progressive overload nudges +1 rep on same-RIR weeks, damps stalls, and bumps load with projected reps", () => {
    const benchTarget = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    // Week 1: 7 reps -> Week 2: 8 reps -> Week 3: 9 reps (newest first) -> nudges +1 rep to 10
    const midProgression = recommendSet(benchTarget, [
        { weight: 80, reps: 9, rir: 2 },
        { weight: 80, reps: 8, rir: 2 },
        { weight: 80, reps: 7, rir: 2 },
        { weight: 80, reps: 6, rir: 2 },
    ]);
    assert.equal(midProgression.weight, 80);
    assert.equal(midProgression.reps, 10);

    // 2 consecutive flat sessions -> stall damping holds 9 reps instead of nagging
    const stalled = recommendSet(benchTarget, [
        { weight: 80, reps: 9, rir: 2 },
        { weight: 80, reps: 9, rir: 2 },
    ]);
    assert.equal(stalled.weight, 80);
    assert.equal(stalled.reps, 9);
    assert.match(stalled.explanation, /matching your last two/i);

    // Week 4: topped out at 10 reps @ 2 RIR -> +5% cap bumps to 82.5 kg with coherent projected reps (9)
    const toppedOut = recommendSet(benchTarget, [
        { weight: 80, reps: 10, rir: 2 },
        { weight: 80, reps: 9, rir: 2 },
        { weight: 80, reps: 8, rir: 2 },
        { weight: 80, reps: 7, rir: 2 },
        { weight: 80, reps: 6, rir: 2 },
    ]);
    assert.equal(toppedOut.weight, 82.5);
    assert.equal(toppedOut.reps, 9);

    // Bodyweight multi-week progression nudges +1 rep and bumps +5 lb with BW_PRIOR projected reps (9)
    const chinTarget = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, loadable: true, unit: "lb" };
    const bwProgress = recommendSet(chinTarget, [
        { weight: 0, reps: 9, rir: 2 },
        { weight: 0, reps: 8, rir: 2 },
        { weight: 0, reps: 7, rir: 2 },
    ]);
    assert.equal(bwProgress.weight, 0);
    assert.equal(bwProgress.reps, 10);

    const bwTopped = recommendSet(chinTarget, [
        { weight: 0, reps: 10, rir: 2 },
        { weight: 0, reps: 9, rir: 2 },
        { weight: 0, reps: 8, rir: 2 },
    ]);
    assert.equal(bwTopped.weight, 5);
    assert.equal(bwTopped.reps, 9);
});

test("caps upward load jumps conservatively while still allowing larger downward deloads", () => {
    const cycle1Bench = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    const benchBump = recommendSet(cycle1Bench, [{ weight: 80, reps: 10, rir: 2 }]);
    assert.ok(benchBump.weight <= 85, `expected bench jump capped at <= 85 kg, got ${benchBump.weight}`);

    const cycle2Bench = { weight: null, reps: 6, maxReps: 10, rir: 1, bodyweight: false, unit: "kg" };
    const cycle2Bump = recommendSet(cycle2Bench, [{ weight: 80, reps: 10, rir: 2 }]);
    assert.ok(cycle2Bump.weight <= 85, `expected cycle 2 bench jump capped at <= 85 kg, got ${cycle2Bump.weight}`);

    const highRepAccessory = { weight: null, reps: 12, maxReps: 20, rir: 2, bodyweight: false, unit: "lb" };
    const accessoryBump = recommendSet(highRepAccessory, [{ weight: 100, reps: 20, rir: 2 }]);
    assert.equal(accessoryBump.weight, 105);

    const deloadTarget = { weight: null, reps: 6, maxReps: 10, rir: 4, bodyweight: false, unit: "kg" };
    const deload = recommendSet(deloadTarget, [{ weight: 80, reps: 6, rir: 0 }]);
    assert.ok(deload.weight <= 72.5, `expected deload <= 72.5 kg, got ${deload.weight}`);
    assert.equal(deload.rir, 4);
});

test("uses 5 lb increments for lb recommendations, expands reps on steep light jumps, and uses 1 kg steps on light kg loads", () => {
    const lightKg = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "kg" };
    const kgBump = recommendSet(lightKg, [{ weight: 8, reps: 15, rir: 2 }]);
    assert.equal(kgBump.weight, 9);

    // 7.5 -> 10 lb (+33%) would crash reps below jumpFloor, so engine expands reps at 7.5 lb first
    const lightLb = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "lb" };
    const lbExpanded = recommendSet(lightLb, [{ weight: 7.5, reps: 15, rir: 2 }]);
    assert.equal(lbExpanded.weight, 7.5);
    assert.equal(lbExpanded.reps, 16);

    // Next session after 25 lb x 15 @ 3 RIR on 10-15 @ 2 RIR cleanly bumps to 30 lb (5 lb increment)
    const legExt = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "lb" };
    const legExtBump = recommendSet(legExt, [{ weight: 25, reps: 15, rir: 3 }]);
    assert.equal(legExtBump.weight, 30);
    assert.equal(legExtBump.weight % 5, 0);
    assert.equal(legExtBump.reps, 8);
});

test("holds prescribed weight and uncaps reps for fixed-weight and bodyweight AMRAP sets", () => {
    const amrapTarget = { weight: 170, reps: 5, rir: 1, bodyweight: false, unit: "lb", isAmrap: true };
    const strong = recommendSet(amrapTarget, [{ weight: 170, reps: 10, rir: 2 }]);
    assert.equal(strong.weight, 170);
    assert.ok(strong.reps >= 10, `expected uncapped AMRAP reps >= 10, got ${strong.reps}`);

    const bwAmrapTarget = { weight: 0, reps: 5, rir: 1, bodyweight: true, unit: "lb", isAmrap: true };
    const bwStrong = recommendSet(bwAmrapTarget, [{ weight: 0, reps: 14, rir: 2 }]);
    assert.equal(bwStrong.weight, 0);
    assert.equal(bwStrong.reps, 15);
});

test("uses reps in reserve to progress at the same added weight for bodyweight movements", () => {
    const goal = { ...target, weight: 0, bodyweight: true };
    const bodyweight = recommendSet(goal, [{ weight: 0, reps: 5, rir: 4 }]);
    assert.equal(bodyweight.weight, 0);
    assert.equal(bodyweight.reps, 7);
    const addedLoad = recommendSet(goal, [{ weight: 25, reps: 5, rir: 2 }, { weight: 0, reps: 12, rir: 3 }]);
    assert.equal(addedLoad.weight, 25);
    assert.equal(addedLoad.reps, 6);
});

test("reduces added weight on overloaded weighted bodyweight sets and adds weight with projected reps when topping out", () => {
    const chinTarget = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, loadable: true, unit: "lb" };
    const tooHeavy = recommendSet(chinTarget, [{ weight: 25, reps: 4, rir: 0 }]);
    assert.ok(tooHeavy.weight < 25, `expected reduced added weight < 25, got ${tooHeavy.weight}`);
    assert.ok(tooHeavy.reps >= 6 && tooHeavy.reps <= 10);

    const toppedOut = recommendSet(chinTarget, [{ weight: 0, reps: 10, rir: 2 }]);
    assert.equal(toppedOut.weight, 5);
    assert.equal(toppedOut.reps, 9);
});

test("anchors fresh Set 1 recommendations on peak prior session set instead of fatigued final set", () => {
    const benchTarget = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    const history = [{
        id: "s1",
        dayIndex: 1,
        name: "Cycle 1 · B Upper",
        program: "V10",
        startedAt: 1000,
        finishedAt: 2000,
        sets: [
            { exercise: "Barbell Bench Press", setId: "day1-workout1-set0", number: 1, warmup: false, loggedAt: 1100, weight: 80, reps: 9, rir: 2 },
            { exercise: "Barbell Bench Press", setId: "day1-workout1-set1", number: 2, warmup: false, loggedAt: 1200, weight: 80, reps: 8, rir: 2 },
            { exercise: "Barbell Bench Press", setId: "day1-workout1-set2", number: 3, warmup: false, loggedAt: 1300, weight: 80, reps: 7, rir: 2 },
        ],
    }];
    const prior = getPriorWorkingSets(history, "Barbell Bench Press", false, "kg");
    assert.equal(prior.length, 1);
    assert.equal(prior[0].reps, 9);

    // Same-RIR fresh Set 1 anchors on peak Set 1 (9) and nudges +1 rep to 10
    const rec = recommendSet(benchTarget, prior, []);
    assert.equal(rec.weight, 80);
    assert.equal(rec.reps, 10);
});

test("normalizes mixed kg/lb history and today working sets without mutating stored sets", () => {
    assert.ok(Math.abs(convertWeight(220.462262, "lb", "kg") - 100) < 0.01);
    assert.ok(Math.abs(convertWeight(100, "kg", "lb") - 220.46) < 0.05);

    const lbSet = {
        exercise: "Barbell Bench Press",
        setId: "day1-workout1-set0",
        number: 1,
        warmup: false,
        loggedAt: 1100,
        weight: 180,
        reps: 8,
        rir: 2,
        unit: "lb",
    };
    const history = [{
        id: "s-lb",
        dayIndex: 1,
        name: "Upper",
        program: "V10",
        startedAt: 1000,
        finishedAt: 2000,
        sets: [lbSet],
    }];

    const priorKg = getPriorWorkingSets(history, "Barbell Bench Press", false, "kg");
    assert.equal(priorKg.length, 1);
    assert.equal(priorKg[0].unit, "kg");
    assert.equal(priorKg[0].weight, 81.5);
    // Original stored set must remain untouched
    assert.equal(lbSet.weight, 180);
    assert.equal(lbSet.unit, "lb");

    const benchTarget = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    const recKg = recommendSet(benchTarget, priorKg, []);
    assert.equal(recKg.weight, 81.5);
    assert.equal(recKg.reps, 9);

    const todayKg = getTodayWorkingSets([lbSet], "Barbell Bench Press", "kg");
    assert.equal(todayKg[0].unit, "kg");
    assert.equal(todayKg[0].weight, 81.5);

    // Weighted bodyweight cross-unit sets round consistently so sameLoad matching includes prior history
    const bwHistory = [{
        id: "s-bw-kg",
        dayIndex: 1,
        name: "Upper",
        program: "V10",
        startedAt: 1000,
        finishedAt: 2000,
        sets: [{
            exercise: "Chin-Up",
            setId: "day1-workout3-set0",
            number: 1,
            warmup: false,
            loggedAt: 1100,
            weight: 10,
            reps: 8,
            rir: 2,
            unit: "kg",
            bodyweight: true,
        }],
    }];
    const bwPriorLb = getPriorWorkingSets(bwHistory, "Chin-Up", true, "lb");
    assert.equal(bwPriorLb[0].weight, 22);
    const bwRec = recommendSet(
        { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, unit: "lb" },
        bwPriorLb,
        [{ weight: 22, reps: 7, rir: 2 }],
    );
    assert.equal(bwRec.weight, 22);
    assert.equal(bwRec.samplesFromHistory, 1);
});

test("sorts today working sets by set number descending even if Set 1 was reopened and re-logged later", () => {
    const todaySets = [
        { exercise: "Barbell Bench Press", setId: "day1-workout1-set0", number: 1, warmup: false, loggedAt: 5000, weight: 80, reps: 9, rir: 2 },
        { exercise: "Barbell Bench Press", setId: "day1-workout1-set1", number: 2, warmup: false, loggedAt: 2000, weight: 80, reps: 7, rir: 1 },
    ];
    const ordered = getTodayWorkingSets(todaySets, "Barbell Bench Press");
    assert.equal(ordered[0].number, 2);
    assert.equal(ordered[1].number, 1);
});

test("computes estimated 1RM cleanly without inflating true 1RM singles", () => {
    assert.equal(Math.round(estimateOneRepMax({ weight: 100, reps: 5, rir: 1 }) ?? 0), 120);
    assert.equal(estimateOneRepMax({ weight: 100, reps: 1, rir: 0 }), 100);
    assert.equal(estimateOneRepMax({ weight: 100, reps: 1, rir: null }), 100);
    assert.equal(Math.round(estimateOneRepMax({ weight: 100, reps: 1, rir: 2 }) ?? 0), 110);
    assert.equal(estimateOneRepMax({ weight: 0, reps: 10, rir: 2 }), null);
});

test("preserves percentage targets and does not classify empty-bar warm-ups as bodyweight", async () => {
    const plan = planDay({ name: "Day 1", workouts: [{ exerciseName: "Squat", sets: [
        { reps: 5, percentage: 40, isAmrap: false }, { section: "" },
        { reps: 3, percentage: 80, isAmrap: true }, { section: "" },
        { reps: 5, percentage: 65, isAmrap: false },
    ] }] }, 0, new Map([["squat", 200]]));
    assert.deepEqual(plan[0].sets.map(set => [set.phase, set.weight]), [["Warm-up", 80], ["Working sets", 160], ["Back-off sets", 130]]);
    assert.equal(plan[0].sets[1].rir, 1);
    assert.equal(plan[0].sets[1].id, "day0-workout0-set2");

    const fsl = parseWorkoutProgram(JSON.parse(await readFile(new URL("../workouts/FSLW1.json", import.meta.url), "utf8")));
    const day1 = planDay(fsl.days[0], 0, new Map([["rdl", 210]]));
    const rdl = day1.find(ex => ex.name === "RDL");
    const chins = day1.find(ex => ex.name === "Chin Ups");
    assert.equal(rdl.sets[0].bodyweight, false);
    assert.equal(rdl.sets[0].weight, null);
    assert.equal(chins.sets[0].bodyweight, true);
    assert.equal(chins.sets[0].weight, 0);
});

test("retains zero RIR, validates zero weight by bodyweight flag, and restores logs cleanly", () => {
    assert.deepEqual(readPerformance({ weight: "0", reps: "5", rir: "0" }), { weight: 0, reps: 5, rir: 0 });
    assert.equal(readPerformance({ weight: "0", reps: "5", rir: "0" }, false), null);
    assert.deepEqual(readPerformance({ weight: "2.5", reps: "5", rir: "" }), { weight: 2.5, reps: 5, rir: null });
    assert.equal(readPerformance({ weight: "", reps: "5", rir: "0" }), null);
    assert.equal(readPerformance({ weight: "   ", reps: "5", rir: "0" }), null);
    const set = { exercise: "Chin Ups", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 2, weight: 0, reps: 5, rir: 0 };
    const active = { id: "1", dayIndex: 0, name: "Day 1", program: "Week 2", startedAt: 1, finishedAt: null, exerciseIndex: 1, drafts: {}, sets: [set] };
    const log = { history: [], active };
    assert.deepEqual(parseWorkoutLog(JSON.stringify(log)), log);
    assert.deepEqual(parseWorkoutLog("broken"), { history: [], active: null });
});

test("returns cleanly to working load after a deload week for both loaded and weighted bodyweight lifts", () => {
    const benchC1 = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    // Most recent session was a deload (70 kg x 5 @ 4 RIR) after Cycle 3 (80 kg x 9 @ 1 RIR)
    const postDeloadSet1 = recommendSet(benchC1, [
        { weight: 70, reps: 5, rir: 4 },
        { weight: 80, reps: 9, rir: 1 },
    ]);
    assert.equal(postDeloadSet1.weight, 80);
    assert.equal(postDeloadSet1.reps, 8);
    assert.match(postDeloadSet1.explanation, /deload/i);

    // Set 2 after logging 80 x 8 @ 2 RIR must also not be dragged down by the deload
    const postDeloadSet2 = recommendSet(
        benchC1,
        [{ weight: 70, reps: 5, rir: 4 }, { weight: 80, reps: 9, rir: 1 }],
        [{ weight: 80, reps: 8, rir: 2 }],
    );
    assert.equal(postDeloadSet2.weight, 80);
    assert.equal(postDeloadSet2.reps, 8);

    // Weighted Chin-Up after unweighted deload returns to working added weight
    const chins = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, unit: "lb" };
    const chinsPostDeload = recommendSet(chins, [
        { weight: 0, reps: 6, rir: 4 },
        { weight: 25, reps: 8, rir: 1 },
    ]);
    assert.equal(chinsPostDeload.weight, 25);
    assert.equal(chinsPostDeload.reps, 7);
    assert.match(chinsPostDeload.explanation, /deload/i);
});

test("matches rep-range anchor across alternating days like Pendulum Squat 6-10 vs 8-12", () => {
    const squatDayA = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "lb", exerciseName: "Pendulum Squat" };
    // Day C (most recent): 185 x 10 @ 2, Day A (prior): 200 x 8 @ 2
    const recA = recommendSet(squatDayA, [
        { weight: 185, reps: 10, rir: 2 },
        { weight: 200, reps: 8, rir: 2 },
    ]);
    assert.equal(recA.weight, 200);
    assert.equal(recA.reps, 9);
    assert.match(recA.explanation, /rep range/i);

    // Topped-out Day A (220 x 10 @ 2) followed by Day C (190 x 11 @ 2) does not regress to 200 on Cycle 2 Day A
    const squatC2A = { weight: null, reps: 6, maxReps: 10, rir: 1, bodyweight: false, unit: "lb", exerciseName: "Pendulum Squat", repBand: "6-10" };
    const recC2A = recommendSet(squatC2A, [
        { weight: 190, reps: 11, rir: 2, repBand: "8-12" },
        { weight: 220, reps: 10, rir: 2, repBand: "6-10" },
    ]);
    assert.ok(recC2A.weight >= 225, `expected progression >= 225 lb on Day A, got ${recC2A.weight}`);
});

test("prevents light-isolation 5 lb yo-yoing via rep expansion and 0.13 step-down hysteresis", () => {
    const latRaise = { weight: null, reps: 12, maxReps: 20, rir: 2, bodyweight: false, unit: "lb" };

    // 15 lb x 20 @ 2 RIR expands reps instead of prematurely jumping +33% to 20 lb
    const expanded = recommendSet(latRaise, [{ weight: 15, reps: 20, rir: 2 }]);
    assert.equal(expanded.weight, 15);
    assert.equal(expanded.reps, 21);

    // Once 15 lb reaches 24 @ 2 RIR, 20 lb lands at jumpFloor (10 reps) cleanly
    const stepped = recommendSet(latRaise, [{ weight: 15, reps: 24, rir: 2 }]);
    assert.equal(stepped.weight, 20);
    assert.equal(stepped.reps, 10);

    // 20 lb x 10 @ 2 RIR holds 20 lb (climbing to 11) instead of yo-yoing -25% back to 15 lb
    const held = recommendSet(latRaise, [{ weight: 20, reps: 10, rir: 2 }]);
    assert.equal(held.weight, 20);
    assert.equal(held.reps, 11);

    // Genuinely overloaded 20 lb x 6 @ 2 RIR drops cleanly to 15 lb with re-projected reps (not 12!)
    const dropped = recommendSet(latRaise, [{ weight: 20, reps: 6, rir: 2 }]);
    assert.equal(dropped.weight, 15);
    assert.ok(dropped.reps >= 17 && dropped.reps <= 20, `expected projected reps ~19, got ${dropped.reps}`);
});

test("adjusts reps on capped load jumps, mid-session overshoots, unweighted AMRAPs, max-weight cap, and weighted BW recovery", () => {
    // High-rep to low-rep shift uses +10% miscalibration escape valve and avoids sandbagging at target.reps
    const squatA = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "lb" };
    const cappedShift = recommendSet(squatA, [{ weight: 100, reps: 20, rir: 2 }]);
    assert.equal(cappedShift.weight, 110);
    assert.equal(cappedShift.reps, 10);

    // Mid-session Set 1 unambiguous overshoot (>= maxReps + 2) steps up load for Set 2
    const benchC1 = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    const overshootSet2 = recommendSet(
        benchC1,
        [{ weight: 75, reps: 8, rir: 2 }],
        [{ weight: 75, reps: 12, rir: 2 }],
    );
    assert.ok(overshootSet2.weight > 75, `expected weight bump > 75 kg, got ${overshootSet2.weight}`);

    // Unweighted AMRAP (weight: null, isAmrap: true) holds weight and uncaps reps
    const openAmrap = recommendSet(
        { weight: null, reps: 5, rir: 1, bodyweight: false, unit: "lb", isAmrap: true },
        [{ weight: 170, reps: 10, rir: 2 }],
    );
    assert.equal(openAmrap.weight, 170);
    assert.equal(openAmrap.reps, 11);

    // Recommendations never exceed the 2000 weight validation cap
    const maxLoaded = recommendSet(squatA, [{ weight: 2000, reps: 10, rir: 2 }]);
    assert.ok(maxLoaded.weight <= 2000);
    const chins = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, loadable: true, unit: "lb" };
    const maxBw = recommendSet(chins, [{ weight: 2000, reps: 10, rir: 2 }]);
    assert.ok(maxBw.weight <= 2000);

    // Weighted bodyweight failure overload (+30 x 5 @ 0 RIR) drops added load enough to land back in 6-10 @ 2 RIR
    const bwRecovery = recommendSet(
        chins,
        [{ weight: 25, reps: 10, rir: 2 }],
        [{ weight: 30, reps: 5, rir: 0 }],
    );
    assert.ok(bwRecovery.weight < 25, `expected realistic added-load reduction below 25 lb, got ${bwRecovery.weight}`);
    assert.ok(bwRecovery.reps >= 6 && bwRecovery.reps <= 10, `expected reps in 6-10, got ${bwRecovery.reps}`);
});

test("handles pure core bodyweight without forcing +5 lb or clamping fatigued sets up to minReps", () => {
    const abWheel = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, loadable: false, unit: "lb" };
    const progressed = recommendSet(abWheel, [{ weight: 0, reps: 10, rir: 2 }]);
    assert.equal(progressed.weight, 0);
    assert.equal(progressed.reps, 11);

    const legRaise = { weight: 0, reps: 8, maxReps: 12, rir: 1, bodyweight: true, loadable: false, unit: "lb" };
    const fatigued = recommendSet(legRaise, [], [{ weight: 0, reps: 7, rir: 1 }]);
    assert.equal(fatigued.weight, 0);
    assert.ok(fatigued.reps <= 7, `expected fatigued rep target <= 7, got ${fatigued.reps}`);
});

test("maintains mid-session load stability across Cycle 3 RIR drops, 1-rep misses, 5/3/1 ramps, and deloads", () => {
    // Cycle 3 Bench: Set 2 hits 80 x 10 @ 1 RIR -> Set 3 (0 RIR) must NOT bump load on final failure set
    const benchC3S3 = { weight: null, reps: 6, maxReps: 10, rir: 0, bodyweight: false, unit: "kg" };
    const c3Hold = recommendSet(benchC3S3, [], [{ weight: 80, reps: 10, rir: 1 }]);
    assert.equal(c3Hold.weight, 80);
    assert.equal(c3Hold.reps, 10);

    // Cycle 3 Bench: Set 2 fatigued to 80 x 7 @ 1 RIR -> Set 3 (0 RIR) holds 7 (does not hallucinate 8)
    const c3Fatigued = recommendSet(benchC3S3, [], [{ weight: 80, reps: 7, rir: 1 }]);
    assert.equal(c3Fatigued.weight, 80);
    assert.equal(c3Fatigued.reps, 7);

    // Option B: 1-rep barbell miss (85 x 5 @ 1 RIR on 6-10) holds 85 kg instead of stripping plates
    const benchC2 = { weight: null, reps: 6, maxReps: 10, rir: 1, bodyweight: false, unit: "kg" };
    const oneRepMiss = recommendSet(benchC2, [], [{ weight: 85, reps: 5, rir: 1 }]);
    assert.equal(oneRepMiss.weight, 85);

    // 2-rep barbell miss (85 x 4 @ 1 RIR on 6-10) drops cleanly with re-projected reps
    const twoRepMiss = recommendSet(benchC2, [], [{ weight: 85, reps: 4, rir: 1 }]);
    assert.ok(twoRepMiss.weight < 85);
    assert.ok(twoRepMiss.reps >= 6);

    // 5/3/1 ramping: 75% x 5 @ 4 RIR ramp set does NOT cap 85% 5+ AMRAP target
    const amrap531 = { weight: 170, reps: 5, rir: 1, bodyweight: false, unit: "lb", isAmrap: true };
    const rampTest = recommendSet(
        amrap531,
        [{ weight: 170, reps: 9, rir: 1 }],
        [{ weight: 150, reps: 5, rir: 4 }],
    );
    assert.equal(rampTest.weight, 170);
    assert.ok(rampTest.reps >= 8, `expected AMRAP >= 8 unaffected by 4-RIR ramp, got ${rampTest.reps}`);

    // Deload Set 1 (-10% cap) & Deload Set 2 continuity (4 RIR -> 3 RIR holds Set 1 deload weight)
    const deloadSquat1 = { weight: null, reps: 6, maxReps: 10, rir: 4, bodyweight: false, unit: "lb", isDeload: true, exerciseName: "Pendulum Squat" };
    const dl1 = recommendSet(deloadSquat1, [{ weight: 220, reps: 9, rir: 1 }]);
    assert.ok(dl1.weight <= 200 && dl1.weight >= 190, `expected ~10% deload drop (195-200 lb), got ${dl1.weight}`);

    const deloadSquat2 = { ...deloadSquat1, rir: 3 };
    const dl2 = recommendSet(deloadSquat2, [{ weight: 220, reps: 9, rir: 1 }], [{ weight: 185, reps: 8, rir: 4 }]);
    assert.equal(dl2.weight, 185);
    assert.equal(dl2.reps, 9);

    // RIR-calibrated deload (95 x 5 @ 4 RIR vs 100 x 8 @ 0 RIR) is filtered on return to Cycle 1
    const benchC1 = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    const rirDeloadReturn = recommendSet(benchC1, [
        { weight: 95, reps: 5, rir: 4, isDeload: true },
        { weight: 100, reps: 8, rir: 0 },
    ]);
    assert.equal(rirDeloadReturn.weight, 100);
    assert.equal(rirDeloadReturn.reps, 6);

    // Cautious lifter logging 4 RIR for 3+ unnamed weeks is NOT falsely skipped back to an old 2 RIR session
    const cautious = recommendSet(benchC1, [
        { weight: 70, reps: 8, rir: 4 },
        { weight: 67.5, reps: 8, rir: 4 },
        { weight: 65, reps: 8, rir: 4 },
        { weight: 60, reps: 8, rir: 2 },
    ]);
    assert.ok(cautious.weight >= 70, `expected cautious lifter progress preserved (>=70), got ${cautious.weight}`);
});

test("applies calendar-time detraining moderation safely on layoffs without crashing light loads", () => {
    const DAY = 86_400_000;
    const now = 1_800_000_000_000;

    // 16 days away: suppresses +1 rep nudge and holds weight/reps
    const bench = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg", now };
    const holdLayoff = recommendSet(bench, [{ weight: 100, reps: 8, rir: 2, loggedAt: now - 16 * DAY }]);
    assert.equal(holdLayoff.weight, 100);
    assert.equal(holdLayoff.reps, 8);

    // 40 days away: moderates capacity (-15%) on heavy Bench
    const longLayoff = recommendSet(bench, [{ weight: 100, reps: 8, rir: 2, loggedAt: now - 40 * DAY }]);
    assert.ok(longLayoff.weight < 100 || longLayoff.reps < 8);
    assert.match(longLayoff.explanation, /time away/i);

    // 25 days away on 15 lb Lateral Raise: moderates reps instead of dropping -33% to 10 lb
    const latRaise = { weight: null, reps: 12, maxReps: 20, rir: 2, bodyweight: false, unit: "lb", now };
    const lightLayoff = recommendSet(latRaise, [{ weight: 15, reps: 16, rir: 2, loggedAt: now - 25 * DAY }]);
    assert.equal(lightLayoff.weight, 15);
    assert.ok(lightLayoff.reps < 16 && lightLayoff.reps >= 12);
});

test("tweaks weight and reps mid-session and next-session when logged RIR is much higher than goal (e.g. 4-5 RIR vs 2 RIR)", () => {
    // Loaded range lift with no history: 100 x 15 @ 4 RIR on 10-15 @ 2 RIR bumps weight instead of holding 100 x 15
    const legExt = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "lb" };
    const easySet1 = recommendSet(legExt, [], [{ weight: 100, reps: 15, rir: 4 }]);
    assert.ok(easySet1.weight > 100, `expected load increase above 100 lb, got ${easySet1.weight}`);
    assert.ok(easySet1.reps >= 10 && easySet1.reps <= 15, `expected reps in 10-15, got ${easySet1.reps}`);

    // Loaded lift WITH prior history: 180 x 8 @ 5 RIR today is not drowned out by older 180 x 8 @ 2 RIR history
    const squat = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "lb", exerciseName: "Pendulum Squat" };
    const easyWithHistory = recommendSet(
        squat,
        [{ weight: 180, reps: 8, rir: 2 }],
        [{ weight: 180, reps: 8, rir: 5 }],
    );
    assert.ok(easyWithHistory.weight > 180, `expected load bump above 180 lb after 5 RIR, got ${easyWithHistory.weight}`);
    assert.ok(easyWithHistory.reps >= 6 && easyWithHistory.reps <= 10, `expected reps in 6-10, got ${easyWithHistory.reps}`);

    // Weighted Chin-Up (3-5 @ 2 RIR): 4 reps @ 5 RIR bumps added weight cleanly into 3-5 @ 2 RIR
    const chins = { weight: 0, reps: 3, maxReps: 5, rir: 2, bodyweight: true, loadable: true, unit: "lb" };
    const easyChins = recommendSet(chins, [], [{ weight: 10, reps: 4, rir: 5 }]);
    assert.ok(easyChins.weight > 10, `expected added weight bump above 10 lb, got ${easyChins.weight}`);
    assert.ok(easyChins.reps >= 3 && easyChins.reps <= 5, `expected reps in 3-5, got ${easyChins.reps}`);

    // Light isolation where +5 lb is too steep: 15 lb x 15 @ 5 RIR increases rep target instead of changing nothing
    const cableLat = { weight: null, reps: 12, maxReps: 20, rir: 2, bodyweight: false, unit: "lb" };
    const easyCable = recommendSet(cableLat, [{ weight: 15, reps: 15, rir: 2 }], [{ weight: 15, reps: 15, rir: 5 }]);
    assert.ok(easyCable.weight > 15 || easyCable.reps > 15, `expected weight or rep bump after 5 RIR, got ${easyCable.weight} x ${easyCable.reps}`);

    // Between-session Set 1 after a 5 RIR session is not pulled back down by older 2 RIR history
    const nextSession = recommendSet(squat, [
        { weight: 180, reps: 8, rir: 5 },
        { weight: 180, reps: 8, rir: 2 },
    ]);
    assert.ok(nextSession.weight > 180 || nextSession.reps >= 10, `expected next-session bump after 5 RIR, got ${nextSession.weight} x ${nextSession.reps}`);
});
