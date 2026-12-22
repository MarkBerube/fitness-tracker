import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
    calculateWeight,
    formatWeight,
    parseTrainingMaxFile,
    parseWorkoutProgram,
} from "../public/assets/core.js";
import { isLoadableBodyweightExercise } from "../public/assets/workout-log.js";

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

test("validates optional plateHelper and historyAliases on workout exercises", () => {
    const valid = parseWorkoutProgram({
        title: "Custom",
        days: [{
            name: "Day 1",
            workouts: [{
                exerciseName: "Barbell Squat",
                plateHelper: true,
                historyAliases: ["Pendulum Squat"],
                sets: [{ reps: 6, maxReps: 10, rir: 2, isAmrap: false }],
            }],
        }],
    });
    assert.equal(valid.days[0].workouts[0].plateHelper, true);
    assert.deepEqual(valid.days[0].workouts[0].historyAliases, ["Pendulum Squat"]);

    assert.throws(() => parseWorkoutProgram({
        title: "Custom",
        days: [{
            name: "Day 1",
            workouts: [{
                exerciseName: "Barbell Squat",
                plateHelper: "yes",
                sets: [{ reps: 6, isAmrap: false }],
            }],
        }],
    }));

    assert.throws(() => parseWorkoutProgram({
        title: "Custom",
        days: [{
            name: "Day 1",
            workouts: [{
                exerciseName: "Barbell Squat",
                historyAliases: [""],
                sets: [{ reps: 6, isAmrap: false }],
            }],
        }],
    }));
});

test("current program rotates cycle squats without alias inheritance, swaps calves for reverse hyperextension, and keeps plate helpers", async () => {
    const text = await readFile(new URL("../workouts/current.json", import.meta.url), "utf8");
    const program = parseWorkoutProgram(JSON.parse(text));
    const allWorkouts = program.days.flatMap(day => day.workouts);

    const squatByDay = new Map([
        ["Cycle 1 · A Lower", "Barbell Squat"],
        ["Cycle 1 · C Chest and Back", "Barbell Squat"],
        ["Cycle 2 · A Lower", "Split Squat"],
        ["Cycle 2 · C Chest and Back", "Split Squat"],
        ["Cycle 3 · A Lower", "Pendulum Squat"],
        ["Cycle 3 · C Chest and Back", "Pendulum Squat"],
        ["Deload · A Lower", "Barbell Squat"],
        ["Deload · C Chest and Back", "Barbell Squat"],
    ]);
    for (const [dayName, expectedSquat] of squatByDay) {
        const day = program.days.find(d => d.name === dayName);
        assert.ok(day, `missing day ${dayName}`);
        const squat = day.workouts.find(w => w.exerciseName === expectedSquat);
        assert.ok(squat, `${dayName} should include ${expectedSquat}`);
        assert.equal(squat.historyAliases, undefined, `${dayName} ${expectedSquat} should not inherit history aliases`);
        assert.equal(Boolean(squat.plateHelper), expectedSquat === "Barbell Squat");
    }

    const calvesOnDayC = program.days
        .filter(d => d.name.includes("C Chest and Back"))
        .map(d => d.workouts.find(w => w.exerciseName === "Standing Machine Calf Raise"));
    assert.equal(calvesOnDayC.length, 4);
    assert.ok(calvesOnDayC.every(w => w && w.bodyweight === false && !w.plateHelper));
    assert.equal(allWorkouts.filter(w => w.exerciseName === "Standing Machine Calf Raise").length, 4);

    const reverseHypers = program.days
        .filter(d => d.name.includes("A Lower"))
        .map(d => d.workouts.find(w => w.exerciseName === "Reverse Hyperextension"));
    assert.equal(reverseHypers.length, 4);
    assert.ok(reverseHypers.every(w => w && w.bodyweight === true && !w.plateHelper));
    assert.equal(allWorkouts.filter(w => w.exerciseName === "Reverse Hyperextension").length, 4);
    assert.equal(isLoadableBodyweightExercise("Reverse Hyperextension"), true);

    const hamstrings = allWorkouts.filter(w => w.exerciseName === "Cable Hamstring Curl");
    assert.equal(hamstrings.length, 4);
    assert.ok(hamstrings.every(w => !w.plateHelper && w.historyAliases?.includes("Standing Pin-Loaded Hamstring Curl")));

    const chestPresses = allWorkouts.filter(w => w.exerciseName === "Seated Pin-Loaded Machine Chest Press");
    assert.equal(chestPresses.length, 4);
    assert.ok(chestPresses.every(w => !w.plateHelper && w.historyAliases?.includes("Seated Plate-Loaded Machine Chest Press")));

    const abWheels = allWorkouts.filter(w => w.exerciseName === "Ab Wheel Rollout");
    assert.equal(abWheels.length, 4);
    assert.ok(abWheels.every(w => w.sets.length === 3));

    const plateHelperNames = new Set(allWorkouts.filter(w => w.plateHelper).map(w => w.exerciseName));
    assert.deepEqual(
        plateHelperNames,
        new Set(["Barbell Squat", "Barbell Bench Press", "Barbell Overhead Press"]),
    );
});
