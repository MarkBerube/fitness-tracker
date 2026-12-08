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
    assert.equal(upper.find(exercise => exercise.name === "Chin-Up").sets[0].weight, 0);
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
    const today = recommendSet(target, [{ weight: 100, reps: 5, rir: 4 }], [
        { weight: 100, reps: 5, rir: null },
        { weight: 100, reps: 5, rir: 0 },
    ]);
    assert.deepEqual([today.weight, today.reps, today.samplesToday, today.samplesFromHistory], [100, 3, 1, 1]);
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
    assert.ok(readyToProgress.weight > 80);
    assert.equal(readyToProgress.reps, 6);
});

test("multi-session progressive overload never regresses reps and cleanly bumps load after topping out", () => {
    const benchTarget = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "kg" };
    // Week 1: 7 reps -> Week 2: 8 reps -> Week 3: 9 reps (newest first)
    const midProgression = recommendSet(benchTarget, [
        { weight: 80, reps: 9, rir: 2 },
        { weight: 80, reps: 8, rir: 2 },
        { weight: 80, reps: 7, rir: 2 },
        { weight: 80, reps: 6, rir: 2 },
    ]);
    assert.equal(midProgression.weight, 80);
    assert.equal(midProgression.reps, 9);

    // Week 4: topped out at 10 reps @ 2 RIR after prior weaker weeks
    const toppedOut = recommendSet(benchTarget, [
        { weight: 80, reps: 10, rir: 2 },
        { weight: 80, reps: 9, rir: 2 },
        { weight: 80, reps: 8, rir: 2 },
        { weight: 80, reps: 7, rir: 2 },
        { weight: 80, reps: 6, rir: 2 },
    ]);
    assert.ok(toppedOut.weight > 80 && toppedOut.weight <= 85, `expected conservative bump (82.5–85 kg), got ${toppedOut.weight}`);
    assert.equal(toppedOut.reps, 6);

    // Bodyweight multi-week progression also avoids regressive reps and bumps load when topping out
    const chinTarget = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, unit: "lb" };
    const bwProgress = recommendSet(chinTarget, [
        { weight: 0, reps: 9, rir: 2 },
        { weight: 0, reps: 8, rir: 2 },
        { weight: 0, reps: 7, rir: 2 },
    ]);
    assert.equal(bwProgress.weight, 0);
    assert.equal(bwProgress.reps, 9);

    const bwTopped = recommendSet(chinTarget, [
        { weight: 0, reps: 10, rir: 2 },
        { weight: 0, reps: 9, rir: 2 },
        { weight: 0, reps: 8, rir: 2 },
    ]);
    assert.equal(bwTopped.weight, 5);
    assert.equal(bwTopped.reps, 6);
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

test("uses 5 lb increments for lb recommendations and realistic kg steps on light loads", () => {
    const lightKg = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "kg" };
    const kgBump = recommendSet(lightKg, [{ weight: 8, reps: 15, rir: 2 }]);
    assert.equal(kgBump.weight, 9);

    const lightLb = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "lb" };
    const lbBump = recommendSet(lightLb, [{ weight: 7.5, reps: 15, rir: 2 }]);
    assert.equal(lbBump.weight, 10);

    const legExt = { weight: null, reps: 10, maxReps: 15, rir: 2, bodyweight: false, unit: "lb" };
    const legExtBump = recommendSet(legExt, [], [{ weight: 25, reps: 15, rir: 3 }]);
    assert.equal(legExtBump.weight, 30);
    assert.equal(legExtBump.weight % 5, 0);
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
    assert.equal(addedLoad.reps, 5);
});

test("reduces added weight on overloaded weighted bodyweight sets and adds weight when topping out", () => {
    const chinTarget = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, unit: "lb" };
    const tooHeavy = recommendSet(chinTarget, [{ weight: 25, reps: 4, rir: 0 }]);
    assert.ok(tooHeavy.weight < 25, `expected reduced added weight < 25, got ${tooHeavy.weight}`);
    assert.equal(tooHeavy.reps, 6);

    const toppedOut = recommendSet(chinTarget, [{ weight: 0, reps: 10, rir: 2 }]);
    assert.equal(toppedOut.weight, 5);
    assert.equal(toppedOut.reps, 6);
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

    const rec = recommendSet(benchTarget, prior, []);
    assert.equal(rec.weight, 80);
    assert.equal(rec.reps, 9);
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
    assert.equal(recKg.reps, 8);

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
    const squatDayA = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "lb" };
    // Day C (most recent): 185 x 10 @ 2, Day A (prior): 200 x 8 @ 2
    const recA = recommendSet(squatDayA, [
        { weight: 185, reps: 10, rir: 2 },
        { weight: 200, reps: 8, rir: 2 },
    ]);
    assert.equal(recA.weight, 200);
    assert.equal(recA.reps, 8);
    assert.match(recA.explanation, /rep range/i);
});

test("floors load on slightly overloaded sets instead of rounding back up to the same weight", () => {
    const latRaise = { weight: null, reps: 12, maxReps: 20, rir: 2, bodyweight: false, unit: "lb" };
    const rec = recommendSet(latRaise, [{ weight: 20, reps: 10, rir: 2 }]);
    assert.equal(rec.weight, 15);
    assert.equal(rec.reps, 12);
    assert.match(rec.explanation, /reduced load/i);
});

test("adjusts reps on capped load jumps, mid-session overshoots, unweighted AMRAPs, max-weight cap, and weighted BW recovery", () => {
    // High-rep to low-rep shift capped at +7.5% does not sandbag at target.reps
    const squatA = { weight: null, reps: 6, maxReps: 10, rir: 2, bodyweight: false, unit: "lb" };
    const cappedShift = recommendSet(squatA, [{ weight: 100, reps: 20, rir: 2 }]);
    assert.equal(cappedShift.weight, 105);
    assert.equal(cappedShift.reps, 10);

    // Mid-session Set 1 overshoot (> maxReps) steps up load for Set 2 despite lighter prior history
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
    const chins = { weight: 0, reps: 6, maxReps: 10, rir: 2, bodyweight: true, unit: "lb" };
    const maxBw = recommendSet(chins, [{ weight: 2000, reps: 10, rir: 2 }]);
    assert.ok(maxBw.weight <= 2000);

    // Weighted bodyweight overload falls back to known-good prior added weight instead of over-dropping
    const bwRecovery = recommendSet(
        chins,
        [{ weight: 25, reps: 10, rir: 2 }],
        [{ weight: 30, reps: 5, rir: 0 }],
    );
    assert.equal(bwRecovery.weight, 25);
    assert.equal(bwRecovery.reps, 6);
});
