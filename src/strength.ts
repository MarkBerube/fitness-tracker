import type { WeightUnit } from "./core.js";

const MAX_WEIGHT = 2000;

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

// High-RIR sets (>= 4 RIR) have higher human estimation noise than sets logged
// close to failure (0-2 RIR), so downweight them relative to hard working sets.
function rirConfidence(rir: number | null): number {
    if (rir === null || rir <= 2) return 1;
    if (rir === 3) return 0.75;
    return 0.45;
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
        const influence = (0.55 ** index) * rirConfidence(set.rir);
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

// Leading high-RIR recovery/deload sessions (rir >= 3 with clearly reduced load/e1RM
// relative to the preceding hard working session) should not trap the lifter at
// deload weights when returning to normal working RIR (target.rir <= 2).
function filterLeadingDeloads(
    prior: readonly SetPerformance[],
    target: StrengthTarget,
): { prior: readonly SetPerformance[]; skippedDeload: boolean } {
    if (target.rir > 2 || prior.length < 2) {
        return { prior, skippedDeload: false };
    }
    const firstHardIndex = prior.findIndex(set => (set.rir ?? 0) <= 2);
    if (firstHardIndex <= 0) {
        return { prior, skippedDeload: false };
    }
    const ref = prior[firstHardIndex];
    if (!ref) return { prior, skippedDeload: false };

    let skipCount = 0;
    for (let i = 0; i < firstHardIndex; i += 1) {
        const set = prior[i];
        if (!set) break;
        const isDeload = target.bodyweight
            ? (set.weight < ref.weight || (set.weight === ref.weight && effectiveReps(set) < effectiveReps(ref) - 1))
            : ((estimateOneRepMax(set) ?? 0) < (estimateOneRepMax(ref) ?? 0) * 0.94);
        if (isDeload) skipCount += 1;
        else break;
    }
    if (skipCount === 0) return { prior, skippedDeload: false };
    return { prior: prior.slice(skipCount), skippedDeload: true };
}

// When an exercise alternates rep ranges across days (e.g. 6-10 on Day A vs 8-12 on Day C),
// prefer a recent session at a different load that already fits today's rep range over
// anchoring on an unrelated lighter/heavier day.
function selectLoadedAnchor(
    prior: readonly SetPerformance[],
    minReps: number,
    maxReps: number,
    targetRir: number,
): { anchorSet: SetPerformance; matchedRepRange: boolean } {
    const first = prior[0]!;
    const firstProjected = effectiveReps(first) - targetRir;
    if (firstProjected >= minReps && firstProjected < maxReps) {
        return { anchorSet: first, matchedRepRange: false };
    }
    for (const candidate of prior.slice(1, 4)) {
        if (candidate.weight === first.weight) continue;
        const candProjected = effectiveReps(candidate) - targetRir;
        const inRange = candProjected >= minReps && candProjected <= maxReps;
        const rightDirection = firstProjected >= maxReps
            ? candidate.weight > first.weight
            : candidate.weight < first.weight;
        if (inRange && rightDirection) {
            return { anchorSet: candidate, matchedRepRange: true };
        }
    }
    return { anchorSet: first, matchedRepRange: false };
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
    const rawPrior = history.filter(isUsable).slice(0, 6);
    const deloadCheck = filterLeadingDeloads(rawPrior, target);
    const prior = deloadCheck.prior;
    const samples = [...current, ...prior];
    const latest = samples[0];
    if (latest === undefined) return planned;
    const previousToday = current[0];
    const minReps = target.maxReps === undefined ? Math.max(1, target.reps - 2) : target.reps;
    const maxReps = target.maxReps ?? Math.min(100, target.reps + 2);
    const returningFromDeload = previousToday === undefined && deloadCheck.skippedDeload;

    if (target.bodyweight) {
        // External weight is an offset on these movements. Compare reps at
        // the same offset so zero added pounds still provides useful evidence.
        const sameLoad = samples.filter(set => set.weight === latest.weight);
        const weightedSum = sameLoad.reduce(
            (sum, set, index) => sum + effectiveReps(set) * (0.5 ** index) * rirConfidence(set.rir),
            0,
        );
        const totalWeight = sameLoad.reduce(
            (sum, set, index) => sum + (0.5 ** index) * rirConfidence(set.rir),
            0,
        );
        const estimate = weightedSum / totalWeight;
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
            let reducedWeight = Math.max(0, Math.round((latest.weight - steps * bwIncrement) / bwIncrement) * bwIncrement);
            const fallbackGood = prior.find(set =>
                set.weight < latest.weight
                && set.weight > reducedWeight
                && effectiveReps(set) - target.rir >= minReps,
            );
            if (fallbackGood) {
                reducedWeight = fallbackGood.weight;
            }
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

        if (Math.min(latest.reps, projectedReps) >= maxReps && latest.weight + bwIncrement <= MAX_WEIGHT) {
            return {
                weight: Math.min(MAX_WEIGHT, latest.weight + bwIncrement),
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
            explanation: returningFromDeload
                ? "Returning to your working weight after your recent deload."
                : "Rep target based on your recent sets at the same added weight.",
            samplesToday,
            samplesFromHistory,
        };
    }

    const anchorChoice = previousToday === undefined && target.weight === null && prior.length > 0
        ? selectLoadedAnchor(prior, minReps, maxReps, target.rir)
        : { anchorSet: latest, matchedRepRange: false };
    const refSet = anchorChoice.anchorSet;

    const desiredReps = target.reps + target.rir;
    const anchor = target.weight ?? refSet.weight;
    const increment = target.unit === "kg"
        ? (anchor >= 10 ? 2.5 : 1)
        : 5;
    const downShift = Math.max(0, desiredReps - effectiveReps(refSet));
    const downRatio = target.weight === null ? clamp(0.075 + downShift * 0.03, 0.075, 0.25) : 0.075;
    const downAllowance = Math.max(increment, anchor * downRatio);
    const upAllowance = Math.max(increment, anchor * 0.075);
    const minimum = Math.max(increment, Math.ceil((anchor - downAllowance) / increment) * increment);
    const maximum = Math.min(MAX_WEIGHT, Math.max(minimum, Math.floor((anchor + upAllowance) / increment) * increment));
    const estimate = fitLoad(samples, desiredReps);
    let plannedLoad = clamp(Math.round(estimate.weight / increment) * increment, minimum, maximum);
    const result = {
        ...planned,
        learned: true,
        samplesToday: current.length,
        samplesFromHistory: samples.length - current.length,
    };

    const todayCapacity = previousToday === undefined ? Infinity : previousToday.weight * (30 + effectiveReps(previousToday));

    if (target.isAmrap) {
        const amrapWeight = target.weight ?? refSet.weight;
        const amrapModelReps = target.reps + (amrapWeight - estimate.weight) / estimate.slope;
        const amrapTodayReps = todayCapacity / amrapWeight - 30 - target.rir;
        const amrapNearRef = Math.abs(refSet.weight - amrapWeight) <= increment / 2;
        const amrapFreshReps = previousToday === undefined && amrapNearRef
            ? effectiveReps(refSet) - target.rir
            : -Infinity;
        const amrapReps = clamp(Math.floor(Math.min(Math.max(amrapModelReps, amrapFreshReps), amrapTodayReps) + 1e-8), 1, 100);
        if (target.weight !== null || amrapReps >= target.reps) {
            return {
                ...result,
                weight: amrapWeight,
                reps: amrapReps,
                explanation: target.weight !== null
                    ? "AMRAP rep target at your prescribed weight."
                    : "AMRAP rep target based on your recent sets.",
            };
        }
    }

    // Invert both load estimates to find how many reps fit at the anchor weight.
    // When the program calls for a similar load, progress in reps before adding weight.
    const nearAnchor = Math.abs(refSet.weight - anchor) <= increment / 2;
    const freshTargetReps = previousToday === undefined && nearAnchor
        ? effectiveReps(refSet) - target.rir
        : -Infinity;
    const modelReps = target.reps + (refSet.weight - estimate.weight) / estimate.slope;
    const todayReps = todayCapacity / refSet.weight - 30 - target.rir;
    const todayOvershotRange = previousToday !== undefined
        && previousToday.weight === refSet.weight
        && previousToday.reps > maxReps
        && todayReps > maxReps;
    const effectiveModelReps = todayOvershotRange
        ? Math.max(modelReps, todayReps)
        : Math.max(modelReps, freshTargetReps);
    const heldReps = Math.floor(Math.min(effectiveModelReps, todayReps) + 1e-8);

    if (((previousToday === undefined && refSet.reps >= maxReps && freshTargetReps >= maxReps) || todayOvershotRange)
        && nearAnchor
        && maximum > refSet.weight
        && plannedLoad <= refSet.weight) {
        const steppedUp = Math.ceil((refSet.weight + 1e-8) / increment) * increment;
        plannedLoad = Math.min(maximum, steppedUp > refSet.weight ? steppedUp : refSet.weight + increment);
    }

    if (nearAnchor && heldReps < minReps) {
        plannedLoad = clamp(Math.floor(estimate.weight / increment) * increment, minimum, maximum);
        if (plannedLoad >= refSet.weight && refSet.weight > increment) {
            const steppedDown = Math.floor((refSet.weight - 1e-8) / increment) * increment;
            plannedLoad = Math.max(minimum, steppedDown);
        }
    }

    if (nearAnchor && heldReps >= minReps && heldReps <= maxReps
        && (Math.min(refSet.reps, heldReps) < maxReps || plannedLoad <= refSet.weight)) {
        const explanation = returningFromDeload
            ? "Returning to your working weight after your recent deload."
            : anchorChoice.matchedRepRange
                ? "Matched to your recent load for this rep range."
                : "Rep target based on what you lifted at this weight.";
        return {
            ...result,
            weight: refSet.weight,
            reps: heldReps,
            explanation,
        };
    }

    const todayToppedOut = previousToday !== undefined
        && previousToday.weight === refSet.weight
        && previousToday.reps >= maxReps
        && todayReps >= maxReps;
    const todayLoadRaw = todayCapacity / (30 + desiredReps) / increment;
    const todayLoad = (todayToppedOut ? Math.ceil(todayLoadRaw) : Math.floor(todayLoadRaw)) * increment;
    // The last set can cap the recommendation below the usual program range.
    const weight = Math.min(MAX_WEIGHT, Math.min(plannedLoad, Math.max(increment, todayLoad)));

    let reps = target.reps;
    if (target.maxReps !== undefined && weight === maximum && estimate.weight > maximum + increment) {
        const projectedAtWeight = Math.floor(
            Math.min(target.reps + (weight - estimate.weight) / estimate.slope, todayCapacity / weight - 30 - target.rir) + 1e-8,
        );
        if (projectedAtWeight > maxReps) {
            reps = maxReps;
        }
    }

    const explanation = weight < plannedLoad
        ? "Adjusted for the effort you logged on your last working set today."
        : nearAnchor && heldReps < minReps && weight < refSet.weight
            ? "Reduced load to bring you back into your target rep range."
            : returningFromDeload
                ? "Returning to your working weight after your recent deload."
                : "Load estimated from your recent weights, reps and RIR for this exercise.";
    return {
        ...result,
        weight,
        reps,
        explanation,
    };
}
