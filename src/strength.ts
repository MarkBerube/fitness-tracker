import type { WeightUnit } from "./core.js";

export interface SetPerformance {
    weight: number;
    reps: number;
    rir: number | null;
}

export interface StrengthTarget {
    weight: number | null;
    reps: number;
    rir: number;
    bodyweight: boolean;
    maxReps?: number;
    unit?: WeightUnit;
    isAmrap?: boolean;
}

export interface Recommendation {
    weight: number | null;
    reps: number;
    rir: number;
    learned: boolean;
    explanation: string;
    samplesToday: number;
    samplesFromHistory: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
    return Math.min(maximum, Math.max(minimum, value));
}

function effectiveReps(set: SetPerformance): number {
    return set.reps + (set.rir ?? 0);
}

export function estimateOneRepMax(set: SetPerformance): number | null {
    if (!Number.isFinite(set.weight) || set.weight <= 0 || !Number.isFinite(set.reps) || set.reps <= 0) {
        return null;
    }
    const totalReps = effectiveReps(set);
    if (totalReps <= 1) return set.weight;
    return set.weight * (1 + totalReps / 30);
}

// Weighted ridge regression of load on effective reps. The prior keeps the
// slope usable until the lifter has logged multiple rep and load combinations.
function fitLoad(sets: readonly SetPerformance[], desiredReps: number): { weight: number; slope: number } {
    let total = 0;
    let reps = 0;
    let load = 0;
    let squares = 0;
    let products = 0;

    sets.forEach((set, index) => {
        const influence = 0.55 ** index;
        const x = effectiveReps(set) - desiredReps;
        total += influence;
        reps += influence * x;
        load += influence * set.weight;
        squares += influence * x * x;
        products += influence * x * set.weight;
    });

    const priorSlope = -load / total / (30 + desiredReps);
    const regularization = 16;
    const fittedSlope = (products - reps * load / total + regularization * priorSlope)
        / (squares - reps * reps / total + regularization);
    const slope = clamp(fittedSlope, priorSlope * 1.75, priorSlope * 0.25);
    return { weight: (load - slope * reps) / total, slope };
}

export function recommendSet(
    target: StrengthTarget,
    history: readonly SetPerformance[],
    today: readonly SetPerformance[] = [],
): Recommendation {
    const planned: Recommendation = {
        weight: target.weight,
        reps: target.reps,
        rir: target.rir,
        learned: false,
        explanation: "Log a working set with RIR to personalize this target.",
        samplesToday: 0,
        samplesFromHistory: 0,
    };
    const isUsable = (set: SetPerformance) => set.rir !== null && (target.bodyweight || set.weight > 0);
    const current = today.filter(isUsable).slice(0, 6);
    const prior = history.filter(isUsable).slice(0, 6);
    const samples = [...current, ...prior];
    const latest = samples[0];
    if (latest === undefined) return planned;
    const previousToday = current[0];
    const minReps = target.maxReps === undefined ? Math.max(1, target.reps - 2) : target.reps;
    const maxReps = target.maxReps ?? Math.min(100, target.reps + 2);

    if (target.bodyweight) {
        // External weight is an offset on these movements. Compare reps at
        // the same offset so zero added pounds still provides useful evidence.
        const sameLoad = samples.filter(set => set.weight === latest.weight);
        const estimate = sameLoad.reduce((sum, set, index) => sum + effectiveReps(set) * 0.5 ** index, 0)
            / sameLoad.reduce((sum, _, index) => sum + 0.5 ** index, 0);
        const freshCapacity = previousToday === undefined
            ? Math.max(estimate, effectiveReps(latest))
            : estimate;
        const capacity = previousToday?.weight === latest.weight && previousToday.rir !== null
            ? Math.min(freshCapacity, effectiveReps(previousToday))
            : freshCapacity;
        const samplesToday = current.filter(set => set.weight === latest.weight).length;
        const samplesFromHistory = sameLoad.length - samplesToday;
        const projectedReps = Math.round(capacity - target.rir);
        const bwIncrement = target.unit === "kg" ? 2.5 : 5;

        if (target.isAmrap) {
            return {
                weight: latest.weight,
                reps: clamp(projectedReps, 1, 100),
                rir: target.rir,
                learned: true,
                explanation: "AMRAP rep target based on your recent sets at the same added weight.",
                samplesToday,
                samplesFromHistory,
            };
        }

        if (latest.weight > 0 && projectedReps < minReps) {
            const deficit = minReps - projectedReps;
            const steps = Math.max(1, Math.ceil(deficit / 2));
            const reducedWeight = Math.max(0, Math.round((latest.weight - steps * bwIncrement) / 2.5) * 2.5);
            return {
                weight: reducedWeight,
                reps: target.reps,
                rir: target.rir,
                learned: true,
                explanation: "Reduced added weight to stay in your target rep range.",
                samplesToday,
                samplesFromHistory,
            };
        }

        if (Math.min(latest.reps, projectedReps) >= maxReps) {
            return {
                weight: latest.weight + bwIncrement,
                reps: target.reps,
                rir: target.rir,
                learned: true,
                explanation: "Ready to add load after topping out your rep range.",
                samplesToday,
                samplesFromHistory,
            };
        }

        return {
            weight: latest.weight,
            reps: clamp(projectedReps, minReps, maxReps),
            rir: target.rir,
            learned: true,
            explanation: "Rep target based on your recent sets at the same added weight.",
            samplesToday,
            samplesFromHistory,
        };
    }

    const desiredReps = target.reps + target.rir;
    const anchor = target.weight ?? latest.weight;
    const increment = target.unit === "kg"
        ? (anchor >= 10 ? 2.5 : 1)
        : (anchor >= 80 ? 5 : 2.5);
    const downShift = Math.max(0, desiredReps - effectiveReps(latest));
    const downRatio = target.weight === null ? clamp(0.075 + downShift * 0.03, 0.075, 0.25) : 0.075;
    const downAllowance = Math.max(increment, anchor * downRatio);
    const upAllowance = Math.max(increment, anchor * 0.075);
    const minimum = Math.max(increment, Math.ceil((anchor - downAllowance) / increment) * increment);
    const maximum = Math.max(minimum, Math.floor((anchor + upAllowance) / increment) * increment);
    const estimate = fitLoad(samples, desiredReps);
    let plannedLoad = clamp(Math.round(estimate.weight / increment) * increment, minimum, maximum);
    const result = {
        ...planned,
        learned: true,
        samplesToday: current.length,
        samplesFromHistory: samples.length - current.length,
    };

    const todayCapacity = previousToday === undefined ? Infinity : previousToday.weight * (30 + effectiveReps(previousToday));

    if (target.isAmrap && target.weight !== null) {
        const amrapModelReps = target.reps + (target.weight - estimate.weight) / estimate.slope;
        const amrapTodayReps = todayCapacity / target.weight - 30 - target.rir;
        const amrapReps = clamp(Math.floor(Math.min(amrapModelReps, amrapTodayReps) + 1e-8), 1, 100);
        return {
            ...result,
            weight: target.weight,
            reps: amrapReps,
            explanation: "AMRAP rep target at your prescribed weight.",
        };
    }

    // Invert both load estimates to find how many reps fit at the last weight.
    // When the program calls for a similar load, progress in reps before adding weight.
    const nearAnchor = Math.abs(latest.weight - anchor) <= increment / 2;
    const freshTargetReps = previousToday === undefined && nearAnchor
        ? effectiveReps(latest) - target.rir
        : -Infinity;
    const modelReps = target.reps + (latest.weight - estimate.weight) / estimate.slope;
    const todayReps = todayCapacity / latest.weight - 30 - target.rir;
    const effectiveModelReps = Math.max(modelReps, freshTargetReps);
    const heldReps = Math.floor(Math.min(effectiveModelReps, todayReps) + 1e-8);

    if (previousToday === undefined
        && nearAnchor
        && latest.reps >= maxReps
        && freshTargetReps >= maxReps
        && maximum > latest.weight
        && plannedLoad <= latest.weight) {
        plannedLoad = Math.min(maximum, latest.weight + increment);
    }

    if (nearAnchor && heldReps >= minReps && heldReps <= maxReps
        && (Math.min(latest.reps, heldReps) < maxReps || plannedLoad <= latest.weight)) {
        return {
            ...result,
            weight: latest.weight,
            reps: heldReps,
            explanation: "Rep target based on what you lifted at this weight.",
        };
    }

    const todayLoad = Math.floor(todayCapacity / (30 + desiredReps) / increment) * increment;
    // The last set can cap the recommendation below the usual program range.
    const weight = Math.min(plannedLoad, Math.max(increment, todayLoad));
    return {
        ...result,
        weight,
        explanation: weight < plannedLoad
            ? "Adjusted for the effort you logged on your last working set today."
            : "Load estimated from your recent weights, reps and RIR for this exercise.",
    };
}
