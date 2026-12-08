import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
    calculateWeight,
    formatWeight,
    getDaySetIds,
    isDayComplete,
    parseStoredSetIds,
    parseTrainingMaxFile,
    parseWorkoutProgram,
} from "../public/assets/core.js";

test("calculates and formats quarter-pound and custom plate increments", () => {
    assert.equal(calculateWeight(65, 125), 81.25);
    assert.equal(calculateWeight(75, 160), 120);
    assert.equal(calculateWeight(65, 72.57, 2.5), 47.5);
    assert.equal(calculateWeight(85, 72.57, 2.5), 62.5);
    assert.equal(formatWeight(81.25), "81.25");
    assert.equal(formatWeight(120), "120");
});

test("handles invalid weight calculation inputs", () => {
    assert.equal(calculateWeight(0, 200), 0);
    assert.equal(calculateWeight(75, Number.NaN), 0);
    assert.equal(calculateWeight(75, 200, 0), 0);
    assert.equal(calculateWeight(75, 200, -2.5), 0);
});

test("parses saved set ids defensively", () => {
    assert.deepEqual([...parseStoredSetIds('["set-1", 3, "set-2"]')], ["set-1", "set-2"]);
    assert.equal(parseStoredSetIds("not json").size, 0);
    assert.equal(parseStoredSetIds(null).size, 0);
});

test("tracks whole-day completion without counting section markers", () => {
    const day = {
        name: "Day 1",
        workouts: [{
            exerciseName: "Squat",
            sets: [
                { reps: 5, isAmrap: false, percentage: 75 },
                { section: "Back-off" },
                { reps: 8, isAmrap: true, percentage: 60 },
            ],
        }],
    };
    const ids = getDaySetIds(day, 0);

    assert.equal(ids.length, 2);
    assert.equal(isDayComplete(day, 0, new Set(ids)), true);
    assert.equal(isDayComplete(day, 0, new Set(ids.slice(0, 1))), false);
});

test("accepts all checked-in workout and training max files", async () => {
    const workoutFiles = [
        "current.json",
        "FSLW1.json",
        "FSLW2.json",
        "FSLW3.json",
        "TMTestW1.json",
    ];
    for (const fileName of workoutFiles) {
        const text = await readFile(new URL(`../workouts/${fileName}`, import.meta.url), "utf8");
        const program = parseWorkoutProgram(JSON.parse(text));
        assert.ok(program.days.length > 0, `${fileName} should have at least one day`);
    }

    const maxText = await readFile(new URL("../workouts/onerepmax.json", import.meta.url), "utf8");
    const maxes = parseTrainingMaxFile(JSON.parse(maxText));
    assert.ok(maxes.exercises.length > 0);
});

test("validates optional explicit unit on workout exercises", () => {
    const valid = parseWorkoutProgram({
        title: "Custom",
        days: [{
            name: "Day 1",
            workouts: [{
                exerciseName: "Incline Press",
                unit: "kg",
                sets: [{ reps: 8, isAmrap: false }],
            }],
        }],
    });
    assert.equal(valid.days[0].workouts[0].unit, "kg");

    assert.throws(() => parseWorkoutProgram({
        title: "Custom",
        days: [{
            name: "Day 1",
            workouts: [{
                exerciseName: "Incline Press",
                unit: "stone",
                sets: [{ reps: 8, isAmrap: false }],
            }],
        }],
    }));
});
