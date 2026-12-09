import type { WeightUnit } from "./core.js";

const MAX_WEIGHT = 2000;
const BW_PRIOR_LB = 175;
const BW_PRIOR_KG = 80;
const DEFAULT_K = 31;
const LOWER_MULTI_JOINT_K = 38;
const MS_PER_DAY = 86_400_000;
const LOWER_MULTI_JOINT_PATTERN = /\b(squat|leg press|lunge|split squat|step[- ]?up|hack|hip thrust|hip abduction|hip adduction|glute bridge)\b/i;

export interface SetPerformance {
    weight: number;
    reps: number;
    rir: number | null;
    loggedAt?: number;
    isDeload?: boolean;
    repBand?: string;
}

export interface StrengthTarget {
    weight: number | null;
    reps: number;
    rir: number;
    bodyweight: boolean;
    maxReps?: number;
    unit?: WeightUnit;
    isAmrap?: boolean;
    loadable?: boolean;
    increment?: number;
    exerciseName?: string;
    isDeload?: boolean;
    repBand?: string;
    now?: number;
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

// Empirical exercise-class load-rep prior (Nuzzo et al., 2024):
// ModEpley(k = 31) matches standard Epley ratios for R > 1 while remaining continuous at R = 1;
// lower-body multi-joint movements sustain more reps at a given %1RM (k = 38).
function enduranceConstant(target: StrengthTarget): number {
    if (target.bodyweight) return DEFAULT_K;
    return target.exerciseName && LOWER_MULTI_JOINT_PATTERN.test(target.exerciseName)
        ? LOWER_MULTI_JOINT_K
        : DEFAULT_K;
}

// Inverse-variance reliability weight (Zourdos et al., 2021; Halperin et al., 2022):
// RIR accuracy is highest at 0-2 RIR and decays sharply at >= 3 RIR and > 12 reps.
function rirConfidence(rir: number | null, reps: number): number {
    const r = Math.max(0, rir ?? 0);
    const sigmaRir = r <= 1 ? 1.0 : r === 2 ? 1.1 : 1.1 + 0.9 * ((r - 2) ** 1.25);
    const sigmaRep = Math.min(1.5, 0.10 * Math.max(0, reps - 12));
    return 1 / (sigmaRir * sigmaRir + sigmaRep * sigmaRep);
}

function recencyWeight(set: SetPerformance, index: number, now?: number): number {
    if (now !== undefined && Number.isFinite(now) && set.loggedAt !== undefined && Number.isFinite(set.loggedAt) && set.loggedAt <= now) {
        const ageDays = Math.max(0, (now - set.loggedAt) / MS_PER_DAY);
        return 0.5 ** (ageDays / 21);
    }
    return 0.55 ** index;
}

function daysSince(set: SetPerformance, now?: number): number {
    if (now === undefined || !Number.isFinite(now) || set.loggedAt === undefined || !Number.isFinite(set.loggedAt) || set.loggedAt > now) {
        return 0;
    }
    return Math.max(0, (now - set.loggedAt) / MS_PER_DAY);
}

function detrainingCut(daysAway: number): number {
    if (daysAway < 21) return 0;
    if (daysAway >= 35) return 0.15;
    return 0.05 + ((daysAway - 21) / 14) * 0.05;
}

function capacityAt(effectiveWeight: number, totalReps: number, k: number): number {
    return effectiveWeight * (1 + Math.max(0, totalReps - 1) / k);
}

function loadForReps(capacity: number, desiredEffectiveReps: number, k: number): number {
    return capacity / (1 + Math.max(0, desiredEffectiveReps - 1) / k);
}

function projectedRepsAt(capacity: number, effectiveWeight: number, targetRir: number, k: number): number {
    return 1 + k * (capacity / effectiveWeight - 1) - targetRir;
}

function fatigueSchedule(prevRir: number): { repDrop: number; loadDropFloor: number } {
    if (prevRir >= 3) return { repDrop: 0, loadDropFloor: 0 };
    if (prevRir === 2) return { repDrop: 0.04, loadDropFloor: 0.01 };
    if (prevRir === 1) return { repDrop: 0.08, loadDropFloor: 0.02 };
    return { repDrop: 0.16, loadDropFloor: 0.04 };
}

function nextSetCapacity(
    prev: SetPerformance,
    bwOffset: number,
    k: number,
    unratedAfter: number,
): { capacity: number; nextEff: number } {
    const effW = prev.weight + bwOffset;
    const prevEff = effectiveReps(prev);
    const prevM = capacityAt(effW, prevEff, k);
    const { repDrop, loadDropFloor } = fatigueSchedule(prev.rir ?? 0);
    const unratedRepFactor = 0.95 ** unratedAfter;
    const unratedLoadFactor = 0.985 ** unratedAfter;
    const nextEff = Math.max(1, prevEff * (1 - repDrop) * unratedRepFactor);
    const mFromRep = capacityAt(effW, nextEff, k);
    const mFloor = prevM * (1 - loadDropFloor) * unratedLoadFactor;
    return { capacity: Math.min(mFromRep, mFloor), nextEff };
}

export function estimateOneRepMax(set: SetPerformance): number | null {
    if (!Number.isFinite(set.weight) || set.weight <= 0 || !Number.isFinite(set.reps) || set.reps <= 0) {
        return null;
    }
    const totalReps = effectiveReps(set);
    if (totalReps <= 1) return set.weight;
    return set.weight * (1 + totalReps / 30);
}

// Two-layer deload filter:
// 1. Always skip leading sessions explicitly tagged as deloads (e.g., "Deload · A Lower").
// 2. Skip up to 2 contiguous unnamed leading high-RIR recovery sessions (protecting cautious
//    lifters who always log 4 RIR and never discarding genuine weight or strength PRs).
function filterLeadingDeloads(
    prior: readonly SetPerformance[],
    target: StrengthTarget,
    bwOffset: number,
    k: number,
): { prior: readonly SetPerformance[]; skippedDeload: boolean } {
    if (target.isDeload || target.rir > 2 || prior.length < 2) {
        return { prior, skippedDeload: false };
    }
    const firstHardIndex = prior.findIndex(set => !set.isDeload && (set.rir ?? 0) <= 2);
    if (firstHardIndex <= 0) {
        return { prior, skippedDeload: false };
    }

    const refPool = prior.slice(firstHardIndex, firstHardIndex + 2);
    let maxRefWeight = 0;
    let maxRefCap = 0;
    let maxRefEff = 0;
    for (const ref of refPool) {
        if (ref.weight > maxRefWeight) maxRefWeight = ref.weight;
        const cap = capacityAt(ref.weight + bwOffset, effectiveReps(ref), k);
        if (cap > maxRefCap) maxRefCap = cap;
        const eff = effectiveReps(ref);
        if (eff > maxRefEff) maxRefEff = eff;
    }

    // Count unnamed high-RIR sessions before the first hard session; if > 2 without deload tags,
    // treat high-RIR as the lifter's normal working habit rather than a deload.
    const unnamedLeading = prior.slice(0, firstHardIndex).filter(set => !set.isDeload).length;
    if (unnamedLeading > 2) {
        return { prior, skippedDeload: false };
    }

    let skipCount = 0;
    for (let i = 0; i < firstHardIndex; i += 1) {
        const set = prior[i];
        if (!set) break;
        if (set.isDeload) {
            skipCount += 1;
            continue;
        }
        const rir = set.rir ?? 0;
        const eff = effectiveReps(set);
        const cap = capacityAt(set.weight + bwOffset, eff, k);
        const isUnnamedDeload = target.bodyweight && bwOffset === 0
            ? (rir >= 4 && eff <= maxRefEff) || (rir === 3 && eff <= maxRefEff - 1)
            : target.bodyweight
                ? (rir >= 4 && set.weight <= maxRefWeight && (set.weight < maxRefWeight || eff <= maxRefEff))
                    || (rir === 3 && (set.weight < maxRefWeight || (set.weight === maxRefWeight && eff <= maxRefEff - 1)))
                : (rir >= 4 && set.weight <= maxRefWeight && cap <= maxRefCap * 1.02)
                    || (rir === 3 && (set.weight < maxRefWeight || cap < maxRefCap * 0.96));
        if (isUnnamedDeload) skipCount += 1;
        else break;
    }
    if (skipCount === 0) return { prior, skippedDeload: false };
    return { prior: prior.slice(skipCount), skippedDeload: true };
}

function selectAnchor(
    prior: readonly SetPerformance[],
    target: StrengthTarget,
    minReps: number,
    maxReps: number,
): { anchorSet: SetPerformance; matchedRepRange: boolean } {
    const first = prior[0]!;
    if (target.repBand && prior.some(set => set.repBand !== undefined)) {
        if (first.repBand === target.repBand) {
            return { anchorSet: first, matchedRepRange: false };
        }
        const sameBand = prior.slice(1, 5).find(set => set.repBand === target.repBand);
        if (sameBand) {
            return { anchorSet: sameBand, matchedRepRange: true };
        }
    }

    const firstProjected = effectiveReps(first) - target.rir;
    if (firstProjected >= minReps && firstProjected < maxReps) {
        return { anchorSet: first, matchedRepRange: false };
    }
    for (const candidate of prior.slice(1, 4)) {
        if (candidate.weight === first.weight) continue;
        const candProjected = effectiveReps(candidate) - target.rir;
        if (firstProjected >= maxReps) {
            // Allow topped-out heavier candidates (e.g. Day A 220x10@2 -> Cycle 2 A 6-10@1)
            // instead of falling back to lighter Day C history.
            if (candidate.weight > first.weight && candProjected >= minReps && candProjected <= firstProjected) {
                return { anchorSet: candidate, matchedRepRange: true };
            }
        } else if (candidate.weight < first.weight && candProjected >= minReps && candProjected <= maxReps) {
            return { anchorSet: candidate, matchedRepRange: true };
        }
    }
    return { anchorSet: first, matchedRepRange: false };
}

function isStalled(prior: readonly SetPerformance[], refSet: SetPerformance, targetBand?: string): boolean {
    const relevant = targetBand && prior.some(set => set.repBand === targetBand)
        ? prior.filter(set => set.repBand === targetBand)
        : prior;
    const prev = relevant.find(set => set !== refSet);
    if (!prev) return false;
    return prev.weight === refSet.weight && effectiveReps(refSet) <= effectiveReps(prev);
}

function recommendPureBodyweight(
    target: StrengthTarget,
    prior: readonly SetPerformance[],
    current: readonly SetPerformance[],
    unratedAfter: number,
    minReps: number,
    maxReps: number,
    skippedDeload: boolean,
): Recommendation {
    const previousToday = current[0];
    const latest = previousToday ?? prior[0]!;
    const samplesToday = current.length;
    const samplesFromHistory = prior.length;

    if (previousToday !== undefined) {
        const prevRir = previousToday.rir ?? 0;
        const prevEff = effectiveReps(previousToday);
        const { repDrop } = target.rir >= 3 ? { repDrop: 0 } : fatigueSchedule(prevRir);
        const nextEff = Math.max(1, prevEff * (1 - repDrop) * (0.95 ** unratedAfter));
        const observedProjected = prevEff - target.rir;
        let reps = Math.round(nextEff - target.rir);
        if (observedProjected >= minReps && prevRir >= 1) {
            reps = Math.max(reps, minReps);
        }
        return {
            weight: 0,
            reps: clamp(reps, 1, 100),
            rir: target.rir,
            learned: true,
            explanation: target.isAmrap
                ? "AMRAP rep target based on your recent bodyweight sets."
                : "Rep target adjusted from your previous bodyweight set today.",
            samplesToday,
            samplesFromHistory,
        };
    }

    const weightedSum = prior.reduce(
        (sum, set, index) => sum + effectiveReps(set) * recencyWeight(set, index, target.now) * rirConfidence(set.rir, set.reps),
        0,
    );
    const totalWeight = prior.reduce(
        (sum, set, index) => sum + recencyWeight(set, index, target.now) * rirConfidence(set.rir, set.reps),
        0,
    );
    const estimateEff = weightedSum / totalWeight;
    const daysAway = daysSince(latest, target.now);
    const cut = detrainingCut(daysAway);
    const baseEff = cut > 0
        ? estimateEff * (1 - cut)
        : Math.max(estimateEff, (latest.rir ?? 0) <= 2 ? effectiveReps(latest) : estimateEff);
    const adjustedEff = baseEff * (0.95 ** unratedAfter);

    let reps = Math.round(adjustedEff - target.rir);
    const stalled = isStalled(prior, latest, target.repBand);
    let nudged = false;
    if (!target.isAmrap
        && !target.isDeload
        && unratedAfter === 0
        && !skippedDeload
        && daysAway < 14
        && reps === latest.reps
        && target.rir === latest.rir
        && !stalled
        && reps < 100) {
        reps += 1;
        nudged = true;
    }

    const upperCap = target.isDeload || target.rir >= 4 ? maxReps : 100;
    const finalReps = clamp(reps, 1, upperCap);
    const explanation = target.isAmrap
        ? "AMRAP rep target based on your recent bodyweight sets."
        : cut > 0
            ? "Moderated rep target after time away from this exercise."
            : skippedDeload
                ? "Returning to your working reps after your recent deload."
                : finalReps > maxReps
                    ? "Topped out range — keep adding reps or progress movement leverage."
                    : nudged
                        ? "Aiming for +1 rep over your last bodyweight session."
                        : stalled && reps === latest.reps && target.rir === latest.rir
                            ? "Holding target after matching your last two sessions — beat it when RIR allows."
                            : "Rep target based on your recent bodyweight sets.";

    return {
        weight: 0,
        reps: finalReps,
        rir: target.rir,
        learned: true,
        explanation,
        samplesToday,
        samplesFromHistory,
    };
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
    const firstUsableToday = today.findIndex(isUsable);
    const unratedAfter = firstUsableToday === -1 ? today.length : firstUsableToday;
    const current = today.filter(isUsable).slice(0, 6);
    const rawPrior = history.filter(isUsable).slice(0, 10);
    if (current.length === 0 && rawPrior.length === 0) return planned;

    const minReps = target.maxReps === undefined ? Math.max(1, target.reps - 2) : target.reps;
    const maxReps = target.maxReps ?? Math.min(100, target.reps + 2);
    const isRangeProgram = target.maxReps !== undefined;
    const isLoadable = !target.bodyweight
        || target.loadable !== false
        || current.some(set => set.weight > 0)
        || rawPrior.some(set => set.weight > 0);

    const bwOffset = target.bodyweight && isLoadable
        ? (target.unit === "kg" ? BW_PRIOR_KG : BW_PRIOR_LB)
        : 0;
    const k = enduranceConstant(target);
    const deloadCheck = filterLeadingDeloads(rawPrior, target, bwOffset, k);
    const prior = deloadCheck.prior.slice(0, 6);

    if (current.length === 0 && prior.length === 0) return planned;

    if (target.bodyweight && !isLoadable) {
        return recommendPureBodyweight(
            target,
            prior,
            current,
            unratedAfter,
            minReps,
            maxReps,
            deloadCheck.skippedDeload,
        );
    }

    const previousToday = current[0];
    const previousHardToday = current.find(set => (set.rir ?? 0) <= 2);
    const returningFromDeload = previousToday === undefined && deloadCheck.skippedDeload;
    const isDeloadTarget = Boolean(target.isDeload) || (target.rir >= 4 && !target.isAmrap);
    const prescribedFixedWeight = !target.bodyweight && target.weight !== null ? target.weight : null;

    // Select fresh reference anchor from prior history (for Set 1 or ramp-set fallback).
    const anchorChoice = previousToday === undefined && prescribedFixedWeight === null && prior.length > 0
        ? selectAnchor(prior, target, minReps, maxReps)
        : { anchorSet: previousToday ?? prior[0]!, matchedRepRange: false };
    const refSet = anchorChoice.anchorSet;

    // 1. Compute M_fresh strictly from prior history (never polluted by fatigued today sets).
    let mFresh: number | null = null;
    if (prior.length > 0) {
        const sameBandCount = target.repBand ? prior.filter(set => set.repBand === target.repBand).length : 0;
        let weightedM = 0;
        let totalW = 0;
        prior.forEach((set, index) => {
            const bandFactor = target.repBand && set.repBand && set.repBand !== target.repBand && sameBandCount >= 2 ? 0.4 : 1;
            const w = recencyWeight(set, index, target.now) * rirConfidence(set.rir, set.reps) * bandFactor;
            weightedM += w * capacityAt(set.weight + bwOffset, effectiveReps(set), k);
            totalW += w;
        });
        mFresh = weightedM / totalW;
    }

    const daysAway = previousToday === undefined && prior.length > 0
        ? daysSince(prior[0]!, target.now)
        : 0;
    const layoffCut = detrainingCut(daysAway);
    const detrainingHold = daysAway >= 14;

    if (mFresh !== null) {
        if (layoffCut > 0 && previousToday === undefined) {
            mFresh *= (1 - layoffCut);
        } else if (previousToday === undefined && ((refSet.rir ?? 0) <= 2 || ((refSet.rir ?? 0) >= target.rir + 2 && !isDeloadTarget))) {
            // Protect multi-session progressive overload and genuine high-RIR jumps from older weaker weeks.
            const refCap = capacityAt(refSet.weight + bwOffset, effectiveReps(refSet), k);
            mFresh = Math.max(mFresh, refCap);
        }
        if (previousToday === undefined && unratedAfter > 0) {
            mFresh *= (0.985 ** unratedAfter);
        }
    }

    // 2. Compute M_next strictly from today (3-case rule for high-RIR sets: deloads, ramps, easy Set 1).
    let mActive: number;
    let anchorWeight: number;
    let usingToday = false;

    if (previousToday !== undefined) {
        const prevRir = previousToday.rir ?? 0;
        if (target.rir >= 3) {
            // Case 1: Intentional deload / high-RIR target — always honor today's chosen weight.
            anchorWeight = prescribedFixedWeight ?? previousToday.weight;
            const next = nextSetCapacity(previousToday, bwOffset, k, unratedAfter);
            mActive = next.capacity;
            usingToday = true;
        } else if (prescribedFixedWeight !== null && prevRir >= 3) {
            // Case 2: Fixed-weight ramp set (e.g., 5/3/1 75% @ 4 RIR -> 85% AMRAP) — ignore high-RIR ceiling.
            anchorWeight = prescribedFixedWeight;
            if (previousHardToday !== undefined) {
                const next = nextSetCapacity(previousHardToday, bwOffset, k, unratedAfter);
                mActive = mFresh !== null ? Math.min(mFresh, next.capacity) : next.capacity;
                usingToday = true;
            } else {
                mActive = mFresh ?? capacityAt(previousToday.weight + bwOffset, effectiveReps(previousToday), k);
            }
        } else if (prevRir >= 3) {
            // Case 3: Autoregulated working day after an unexpectedly easy high-RIR set.
            anchorWeight = previousToday.weight;
            const prevCap = capacityAt(previousToday.weight + bwOffset, effectiveReps(previousToday), k);
            if (mFresh !== null) {
                mActive = prevRir >= target.rir + 2
                    ? Math.max(prevCap, prevCap * 0.75 + mFresh * 0.25)
                    : previousToday.weight < (prior[0]?.weight ?? previousToday.weight)
                        ? Math.max(prevCap, mFresh)
                        : (prevCap * 0.65 + mFresh * 0.35);
            } else {
                mActive = prevCap;
            }
            usingToday = true;
        } else {
            // Standard hard Set 2+ (0-2 RIR) — strictly decoupled M_next with unified fatigue step.
            anchorWeight = prescribedFixedWeight ?? previousToday.weight;
            const next = nextSetCapacity(previousToday, bwOffset, k, unratedAfter);
            mActive = next.capacity;
            usingToday = true;
        }
    } else {
        anchorWeight = prescribedFixedWeight ?? refSet.weight;
        mActive = mFresh!;
    }

    const anchorEffW = anchorWeight + bwOffset;
    const increment = target.increment ?? (target.unit === "kg"
        ? (anchorWeight >= 10 || target.bodyweight ? 2.5 : 1)
        : 5);
    const minWeight = target.bodyweight ? 0 : increment;
    const rawProjAtAnchor = projectedRepsAt(mActive, anchorEffW, target.rir, k);
    const projAtAnchor = Math.round(rawProjAtAnchor);

    const highRirMidSession = usingToday
        && previousToday !== undefined
        && prescribedFixedWeight === null
        && !isDeloadTarget
        && target.rir > 0
        && target.rir <= 2
        && (previousToday.rir ?? 0) >= target.rir + 2;
    const highRirSurplus = highRirMidSession ? (previousToday!.rir ?? 0) - target.rir : 0;

    const upRatio = highRirMidSession
        ? (highRirSurplus >= 3 ? 0.15 : 0.10)
        : previousToday === undefined && rawProjAtAnchor > maxReps + 3 && !target.bodyweight
            ? 0.10
            : 0.05;
    const upAllowance = target.bodyweight
        ? (highRirMidSession
            ? Math.max(increment, Math.round((anchorEffW * (highRirSurplus >= 3 ? 0.10 : 0.08)) / increment) * increment)
            : increment)
        : Math.max(increment, anchorWeight * upRatio);
    const downShift = Math.max(0, target.reps + target.rir - effectiveReps(refSet));
    const downRatio = prescribedFixedWeight === null ? clamp(0.075 + downShift * 0.03, 0.075, 0.25) : 0.075;
    const downAllowance = Math.max(increment, (target.bodyweight ? anchorEffW : anchorWeight) * downRatio);

    const minimumWeight = Math.max(minWeight, Math.ceil((anchorWeight - downAllowance) / increment) * increment);
    const maximumWeight = Math.min(MAX_WEIGHT, Math.max(minimumWeight, Math.floor((anchorWeight + upAllowance) / increment) * increment));

    const resultBase = {
        ...planned,
        learned: true,
        samplesToday: current.length,
        samplesFromHistory: prior.length,
    };

    // 3. AMRAP branch (fixed-weight or open-weight).
    if (target.isAmrap) {
        const amrapReps = clamp(Math.floor(rawProjAtAnchor + 1e-8), 1, 100);
        if (prescribedFixedWeight !== null || amrapReps >= target.reps || anchorWeight <= minWeight) {
            return {
                ...resultBase,
                weight: anchorWeight,
                reps: amrapReps,
                explanation: prescribedFixedWeight !== null
                    ? "AMRAP rep target at your prescribed weight."
                    : "AMRAP rep target based on your recent sets.",
            };
        }
        const desired = target.reps + target.rir;
        const dropW = clamp(Math.floor((loadForReps(mActive, desired, k) - bwOffset) / increment) * increment, minimumWeight, anchorWeight - increment);
        const dropReps = clamp(Math.floor(projectedRepsAt(mActive, dropW + bwOffset, target.rir, k) + 1e-8), 1, 100);
        return {
            ...resultBase,
            weight: dropW,
            reps: dropReps,
            explanation: "Reduced load for your AMRAP rep target.",
        };
    }

    // 4. Deload Set 1 prescription (-10% load cap with discrete-increment guard so light DBs hold & cut reps).
    if (previousToday === undefined && isDeloadTarget && prescribedFixedWeight === null && (refSet.rir ?? 0) <= 2) {
        let deloadWeight = anchorWeight;
        if (target.bodyweight && anchorWeight > 0) {
            deloadWeight = Math.max(0, anchorWeight - increment);
        } else if (!target.bodyweight && anchorWeight > increment && increment / anchorWeight <= 0.15) {
            const cap90 = Math.max(minWeight, Math.floor((anchorWeight * 0.90) / increment) * increment);
            const deloadMin = Math.min(minimumWeight, cap90);
            const fitted = clamp(Math.round((loadForReps(mActive, target.reps + target.rir, k) - bwOffset) / increment) * increment, deloadMin, cap90);
            deloadWeight = Math.min(cap90, fitted);
        } else {
            const fitted = clamp(Math.floor((loadForReps(mActive, target.reps + target.rir, k) - bwOffset) / increment) * increment, minimumWeight, anchorWeight);
            if (rawProjAtAnchor < minReps && increment / anchorWeight <= 0.15) {
                deloadWeight = fitted;
            }
        }
        const deloadReps = clamp(Math.round(projectedRepsAt(mActive, deloadWeight + bwOffset, target.rir, k)), minReps, maxReps);
        return {
            ...resultBase,
            weight: deloadWeight,
            reps: deloadReps,
            explanation: deloadWeight < anchorWeight
                ? "Lightened load for a controlled deload session."
                : "Reduced reps for a controlled deload session.",
        };
    }

    // 5. Mid-session Set 2+ logic (strict load stability + Option B 0.13 hold-vs-drop).
    if (usingToday && previousToday !== undefined) {
        const prevRir = previousToday.rir ?? 0;
        const observedProjected = effectiveReps(previousToday) - target.rir;
        const observedDeficit = minReps - observedProjected;
        let heldReps = projAtAnchor;

        // Speculative-floor invariant: never preemptively drop below minReps when prior set was in-range at >= 1 RIR.
        if (observedProjected >= minReps && prevRir >= 1) {
            heldReps = Math.max(heldReps, minReps);
        }

        // Deload / high-RIR target Set 2+: hold weight (never ramp up mid-deload).
        if (target.rir >= 3 || isDeloadTarget) {
            return {
                ...resultBase,
                weight: anchorWeight,
                reps: clamp(heldReps, 1, maxReps),
                explanation: "Holding deload weight for a controlled effort.",
            };
        }

        // High-RIR mid-session recalibration (e.g. logged 4-5 RIR when goal is 2 RIR):
        // increase weight (and tune reps) to bring the next set onto the goal RIR,
        // or expand reps if the next weight jump is too steep.
        if (highRirMidSession) {
            const aimReps = isRangeProgram ? Math.round((minReps + maxReps) / 2) : target.reps;
            const desired = aimReps + target.rir;
            const fittedW = loadForReps(mActive, desired, k) - bwOffset;
            const steppedUp = Math.ceil((anchorWeight + 1e-8) / increment) * increment;
            if (maximumWeight > anchorWeight) {
                const candidateW = clamp(
                    Math.max(steppedUp, Math.round(fittedW / increment) * increment),
                    steppedUp,
                    maximumWeight,
                );
                const nextProj = Math.round(projectedRepsAt(mActive, candidateW + bwOffset, target.rir, k));
                const stepUpPct = target.bodyweight
                    ? (candidateW - anchorWeight) / anchorEffW
                    : (candidateW - anchorWeight) / anchorWeight;
                const jumpFloor = stepUpPct > 0.15
                    ? (minReps >= 8 ? Math.max(6, minReps - 2) : Math.max(1, minReps - 1))
                    : minReps;
                if (candidateW > anchorWeight && nextProj >= jumpFloor) {
                    return {
                        ...resultBase,
                        weight: candidateW,
                        reps: isRangeProgram ? clamp(nextProj, jumpFloor, maxReps) : target.reps,
                        explanation: "Increased load to match your target RIR after an easy set.",
                    };
                }
            }
            const expandedMax = Math.min(30, maxReps + 8);
            const bumpedReps = clamp(Math.max(previousToday.reps + 1, heldReps), minReps, expandedMax);
            return {
                ...resultBase,
                weight: anchorWeight,
                reps: bumpedReps,
                explanation: "Increased rep target to match your target RIR after an easy set.",
            };
        }

        // Only allow a mid-session upward bump on an unambiguous starting-weight undershoot (never onto 0 RIR).
        const clearMidSessionUndershoot = prescribedFixedWeight === null
            && previousToday.reps > maxReps
            && observedProjected >= maxReps + 2
            && target.rir > 0
            && maximumWeight > anchorWeight;
        if (clearMidSessionUndershoot) {
            const steppedUp = Math.min(maximumWeight, Math.max(anchorWeight + increment, Math.ceil((anchorWeight + 1e-8) / increment) * increment));
            const nextProj = Math.round(projectedRepsAt(mActive, steppedUp + bwOffset, target.rir, k));
            const stepUpPct = target.bodyweight ? increment / anchorEffW : (steppedUp - anchorWeight) / anchorWeight;
            const jumpFloor = stepUpPct > 0.15
                ? (minReps >= 8 ? Math.max(6, minReps - 2) : Math.max(1, minReps - 1))
                : minReps;
            if (nextProj >= jumpFloor) {
                return {
                    ...resultBase,
                    weight: steppedUp,
                    reps: isRangeProgram ? clamp(nextProj, jumpFloor, maxReps) : target.reps,
                    explanation: "Stepped up load after a much lighter-than-expected set today.",
                };
            }
        }

        // Option B mid-session drop (0.13 duality): drop only on >= 2 realized deficit, < 5 observed reps, or post-0-RIR collapse.
        const deficit = minReps - heldReps;
        const shouldConsiderDrop = anchorWeight > minWeight && heldReps < minReps && (
            (observedDeficit >= 2) || (observedProjected < 5) || (prevRir === 0 && (deficit >= 2 || heldReps < 5))
        );
        if (shouldConsiderDrop) {
            const desired = target.reps + target.rir;
            const rawDrop = Math.floor((loadForReps(mActive, desired, k) - bwOffset) / increment) * increment;
            const upperDrop = Math.max(minWeight, Math.min(anchorWeight, previousToday.weight) - increment);
            let dropW = clamp(rawDrop, minWeight, upperDrop);
            if (target.bodyweight) {
                const fallbackGood = prior.find(set =>
                    set.weight < anchorWeight
                    && set.weight > dropW
                    && effectiveReps(set) - target.rir >= minReps
                    && Math.round(projectedRepsAt(mActive, set.weight + bwOffset, target.rir, k)) >= minReps,
                );
                if (fallbackGood) dropW = fallbackGood.weight;
            }
            const dropPct = target.bodyweight ? (anchorWeight - dropW) / anchorEffW : (anchorWeight - dropW) / anchorWeight;
            const repsAtDrop = Math.round(projectedRepsAt(mActive, dropW + bwOffset, target.rir, k));
            const dropValid = (repsAtDrop <= maxReps || !isRangeProgram) && (dropPct <= 0.13 || deficit >= 3 || heldReps < 5);
            if (dropValid) {
                return {
                    ...resultBase,
                    weight: dropW,
                    reps: isRangeProgram ? clamp(repsAtDrop, 1, maxReps) : target.reps,
                    explanation: "Adjusted for the effort you logged on your last working set today.",
                };
            }
        }

        const clampedHold = Math.max(1, Math.min(maxReps, heldReps));
        return {
            ...resultBase,
            weight: anchorWeight,
            reps: clampedHold,
            explanation: heldReps < minReps && anchorWeight > minWeight
                ? `Holding ${anchorWeight} ${target.unit ?? "lb"} — dropping weight would be too light for this rep range.`
                : "Rep target adjusted from your previous working set today.",
        };
    }

    // 6. Between-session Set 1 progression (fresh M_fresh).
    const stalled = isStalled(prior, refSet, target.repBand);
    const softMaxReps = Math.min(30, maxReps + 8);

    // Fixed-weight prescribed sets (e.g., 5/3/1 non-AMRAP sets): hold if in-range, else adjust weight.
    if (prescribedFixedWeight !== null) {
        if (projAtAnchor >= minReps && projAtAnchor <= maxReps
            && (Math.min(refSet.reps, projAtAnchor) < maxReps || maximumWeight <= anchorWeight)) {
            return {
                ...resultBase,
                weight: anchorWeight,
                reps: projAtAnchor,
                explanation: "Rep target based on what you lifted at this weight.",
            };
        }
        const desired = target.reps + target.rir;
        const fitted = loadForReps(mActive, desired, k);
        const adjusted = projAtAnchor < minReps
            ? clamp(Math.floor(fitted / increment) * increment, minimumWeight, maximumWeight)
            : clamp(Math.round(fitted / increment) * increment, minimumWeight, maximumWeight);
        return {
            ...resultBase,
            weight: adjusted,
            reps: target.reps,
            explanation: "Load estimated from your recent weights, reps and RIR for this exercise.",
        };
    }

    // Case A: Topped out maxReps -> evaluate upward bump with jumpFloor & light-isolation rep expansion.
    const readyToProgress = !detrainingHold
        && ((refSet.reps >= maxReps && projAtAnchor >= maxReps) || projAtAnchor > maxReps);
    if (readyToProgress && maximumWeight > anchorWeight) {
        const desired = target.reps + target.rir;
        const fittedW = loadForReps(mActive, desired, k) - bwOffset;
        const steppedUp = Math.ceil((anchorWeight + 1e-8) / increment) * increment;
        const candidateW = clamp(
            Math.max(steppedUp, Math.round(fittedW / increment) * increment),
            steppedUp,
            maximumWeight,
        );
        const stepUpPct = target.bodyweight
            ? (candidateW - anchorWeight) / anchorEffW
            : (candidateW - anchorWeight) / anchorWeight;
        const jumpFloor = stepUpPct > 0.15
            ? (minReps >= 8 ? Math.max(6, minReps - 2) : Math.max(1, minReps - 1))
            : minReps;
        const projAtNext = Math.round(projectedRepsAt(mActive, candidateW + bwOffset, target.rir, k));

        if (projAtNext >= jumpFloor || (projAtAnchor >= softMaxReps && projAtNext >= Math.min(6, minReps))) {
            const bumpReps = isRangeProgram
                ? clamp(projAtNext, Math.min(jumpFloor, projAtNext), target.bodyweight ? Math.max(minReps, maxReps - 1) : maxReps)
                : target.reps;
            const startedBelowMin = isRangeProgram && bumpReps < minReps;
            return {
                ...resultBase,
                weight: candidateW,
                reps: Math.max(1, bumpReps),
                explanation: startedBelowMin
                    ? `Stepped up +${candidateW - anchorWeight} ${target.unit ?? "lb"}; starting at ${bumpReps} reps to match the larger jump.`
                    : "Ready to add load after topping out your rep range.",
            };
        }

        // Next increment is too large (>15%) to land at jumpFloor -> hold weight & expand reps past maxReps.
        let expandedReps = clamp(projAtAnchor, maxReps, softMaxReps);
        if (!returningFromDeload
            && daysAway < 14
            && expandedReps === refSet.reps
            && target.rir === refSet.rir
            && !stalled
            && expandedReps < softMaxReps) {
            expandedReps += 1;
        }
        return {
            ...resultBase,
            weight: anchorWeight,
            reps: expandedReps,
            explanation: `Building extra reps at ${anchorWeight} ${target.unit ?? "lb"} so the +${increment} ${target.unit ?? "lb"} jump lands cleanly in range.`,
        };
    }

    // Case B: Anchor load is too heavy (< minReps) -> apply Option B 0.13 duality (prevents light-DB yo-yo).
    if (projAtAnchor < minReps) {
        const deficit = minReps - projAtAnchor;
        if (anchorWeight > minWeight && (deficit >= 2 || projAtAnchor < 5)) {
            const desired = target.reps + target.rir;
            const rawDrop = Math.floor((loadForReps(mActive, desired, k) - bwOffset) / increment) * increment;
            let dropW = clamp(rawDrop, minimumWeight, anchorWeight - increment);
            if (target.bodyweight) {
                const fallbackGood = prior.find(set =>
                    set.weight < anchorWeight
                    && set.weight > dropW
                    && effectiveReps(set) - target.rir >= minReps,
                );
                if (fallbackGood) dropW = fallbackGood.weight;
            }
            const dropPct = target.bodyweight ? (anchorWeight - dropW) / anchorEffW : (anchorWeight - dropW) / anchorWeight;
            const repsAtDrop = Math.round(projectedRepsAt(mActive, dropW + bwOffset, target.rir, k));
            const discreteOk = layoffCut > 0
                ? dropPct <= Math.max(layoffCut * 1.5, 0.15)
                : (dropPct <= 0.13 || deficit >= 3 || projAtAnchor < 5);
            if ((repsAtDrop <= maxReps || !isRangeProgram) && discreteOk) {
                return {
                    ...resultBase,
                    weight: dropW,
                    reps: isRangeProgram ? clamp(repsAtDrop, minReps, maxReps) : target.reps,
                    explanation: layoffCut > 0
                        ? "Moderated load after time away from this exercise."
                        : target.bodyweight
                            ? "Reduced added weight to stay in your target rep range."
                            : "Reduced load to bring you back into your target rep range.",
                };
            }
        }

        // Hold weight (dropping would overshoot maxReps or cause a >13% cliff) and nudge +1 rep if same-RIR.
        let holdReps = Math.max(1, projAtAnchor);
        if (!returningFromDeload
            && daysAway < 14
            && holdReps === refSet.reps
            && target.rir === refSet.rir
            && !stalled) {
            holdReps += 1;
        }
        return {
            ...resultBase,
            weight: anchorWeight,
            reps: holdReps,
            explanation: layoffCut > 0
                ? "Moderated rep target after time away from this exercise."
                : anchorWeight > minWeight
                    ? `Holding ${anchorWeight} ${target.unit ?? "lb"} — dropping ${increment} ${target.unit ?? "lb"} would be too light for this rep range.`
                    : "Rep target based on your recent sets.",
        };
    }

    // Case C: In-range hold — apply bounded +1 rep Set-1 same-RIR nudge (with 2-session stall damping).
    let finalReps = clamp(projAtAnchor, minReps, maxReps);
    let nudged = false;
    if (!returningFromDeload
        && !detrainingHold
        && unratedAfter === 0
        && finalReps === refSet.reps
        && target.rir === refSet.rir
        && !stalled
        && finalReps < maxReps) {
        finalReps += 1;
        nudged = true;
    }

    const explanation = layoffCut > 0
        ? "Moderated rep target after time away from this exercise."
        : returningFromDeload
            ? "Returning to your working weight after your recent deload."
            : anchorChoice.matchedRepRange
                ? "Matched to your recent load for this rep range."
                : nudged
                    ? "Aiming for +1 rep over your last session at this weight."
                    : stalled && finalReps === refSet.reps && target.rir === refSet.rir
                        ? "Holding target after matching your last two sessions — beat it when RIR allows."
                        : target.bodyweight
                            ? "Rep target based on your recent sets at the same added weight."
                            : "Rep target based on what you lifted at this weight.";

    return {
        ...resultBase,
        weight: anchorWeight,
        reps: finalReps,
        explanation,
    };
}
