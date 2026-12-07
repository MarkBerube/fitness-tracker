import assert from "node:assert/strict";
import test from "node:test";
import { recommendSet } from "../public/assets/strength.js";
import { parseWorkoutLog, planDay, readPerformance, weightUnit } from "../public/assets/workout-log.js";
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

test("uses reps in reserve to progress at the same added weight for bodyweight movements", () => {
    const goal = { ...target, weight: 0, bodyweight: true };
    const bodyweight = recommendSet(goal, [{ weight: 0, reps: 5, rir: 4 }]);
    assert.equal(bodyweight.weight, 0);
    assert.equal(bodyweight.reps, 7);
    const addedLoad = recommendSet(goal, [{ weight: 25, reps: 5, rir: 2 }, { weight: 0, reps: 12, rir: 3 }]);
    assert.equal(addedLoad.weight, 25);
    assert.equal(addedLoad.reps, 5);
});

test("preserves percentage targets and recognizes the bundled warm-up and back-off groups", () => {
    const plan = planDay({ name: "Day 1", workouts: [{ exerciseName: "Squat", sets: [
        { reps: 5, percentage: 40, isAmrap: false }, { section: "" },
        { reps: 3, percentage: 80, isAmrap: true }, { section: "" },
        { reps: 5, percentage: 65, isAmrap: false },
    ] }] }, 0, new Map([["squat", 200]]));
    assert.deepEqual(plan[0].sets.map(set => [set.phase, set.weight]), [["Warm-up", 80], ["Working sets", 160], ["Back-off sets", 130]]);
    assert.equal(plan[0].sets[1].rir, 1);
    assert.equal(plan[0].sets[1].id, "day0-workout0-set2");
});

test("retains zero RIR and leaves an omitted RIR unknown when restoring the log", () => {
    assert.deepEqual(readPerformance({ weight: "0", reps: "5", rir: "0" }), { weight: 0, reps: 5, rir: 0 });
    assert.deepEqual(readPerformance({ weight: "2.5", reps: "5", rir: "" }), { weight: 2.5, reps: 5, rir: null });
    assert.equal(readPerformance({ weight: "", reps: "5", rir: "0" }), null);
    const set = { exercise: "Chin Ups", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 2, weight: 0, reps: 5, rir: 0 };
    const active = { id: "1", dayIndex: 0, name: "Day 1", program: "Week 2", startedAt: 1, finishedAt: null, exerciseIndex: 1, drafts: {}, sets: [set] };
    const log = { history: [], active };
    assert.deepEqual(parseWorkoutLog(JSON.stringify(log)), log);
    assert.deepEqual(parseWorkoutLog("broken"), { history: [], active: null });
});
