import assert from "node:assert/strict";
import test from "node:test";
import {
    clearCycleProgress,
    CORRUPTED_BACKUP_KEY,
    CYCLE_COOKIE_NAME,
    CYCLE_PROGRESS_KEY,
    DEFAULT_REST_SECONDS,
    isQuotaError,
    loadCachedProgram,
    loadCycleProgress,
    loadRestSeconds,
    loadStoredLog,
    parseBackupImport,
    PROGRAM_CACHE_KEY,
    resolveBootData,
    REST_PREF_KEY,
    saveCachedProgram,
    saveCycleProgress,
    saveRestSeconds,
    saveStoredLog,
    STORAGE_KEY,
} from "../public/assets/storage.js";

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
    };
}

const sampleProgram = {
    title: "Offline Test",
    days: [{ name: "Day 1", workouts: [{ exerciseName: "Squat", sets: [{ reps: 5, isAmrap: false }] }] }],
};
const sampleMaxes = [{ exerciseName: "Squat", weight: 240 }];

test("loadStoredLog handles empty, valid, corrupted JSON, structurally corrupted records, and unavailable storage", () => {
    const empty = loadStoredLog(createMemoryStorage());
    assert.equal(empty.status, "empty");
    assert.deepEqual(empty.log, { active: null, history: [] });

    const validRaw = JSON.stringify({ active: null, history: [] });
    const valid = loadStoredLog(createMemoryStorage({ [STORAGE_KEY]: validRaw }));
    assert.equal(valid.status, "ok");
    assert.equal(valid.raw, validRaw);

    const corruptedStorage = createMemoryStorage({ [STORAGE_KEY]: "{not-valid-json" });
    let backupWrites = 0;
    const origSetItem = corruptedStorage.setItem;
    corruptedStorage.setItem = (key, value) => {
        if (key === CORRUPTED_BACKUP_KEY) backupWrites += 1;
        origSetItem(key, value);
    };
    const corrupted = loadStoredLog(corruptedStorage);
    assert.equal(corrupted.status, "corrupted");
    assert.equal(corrupted.backedUp, true);
    assert.equal(corruptedStorage.getItem(CORRUPTED_BACKUP_KEY), "{not-valid-json");
    assert.equal(corruptedStorage.getItem(STORAGE_KEY), "{not-valid-json");
    assert.equal(backupWrites, 1);
    // Repeated reads of the same corrupted raw value do not rewrite backup redundantly
    const corruptedAgain = loadStoredLog(corruptedStorage);
    assert.equal(corruptedAgain.status, "corrupted");
    assert.equal(corruptedAgain.backedUp, true);
    assert.equal(backupWrites, 1);

    const nonObjectStorage = createMemoryStorage({ [STORAGE_KEY]: '"just a string"' });
    const nonObject = loadStoredLog(nonObjectStorage);
    assert.equal(nonObject.status, "corrupted");
    assert.equal(nonObject.backedUp, true);

    const badHistoryRaw = JSON.stringify({ active: null, history: "not-an-array" });
    const badHistoryStorage = createMemoryStorage({ [STORAGE_KEY]: badHistoryRaw });
    const badHistory = loadStoredLog(badHistoryStorage);
    assert.equal(badHistory.status, "corrupted");
    assert.equal(badHistory.backedUp, true);
    assert.equal(badHistoryStorage.getItem(CORRUPTED_BACKUP_KEY), badHistoryRaw);

    const badActiveRaw = JSON.stringify({ active: 123, history: [] });
    const badActiveStorage = createMemoryStorage({ [STORAGE_KEY]: badActiveRaw });
    const badActive = loadStoredLog(badActiveStorage);
    assert.equal(badActive.status, "corrupted");
    assert.equal(badActive.backedUp, true);
    assert.equal(badActiveStorage.getItem(CORRUPTED_BACKUP_KEY), badActiveRaw);

    const unavailable = loadStoredLog(null);
    assert.equal(unavailable.status, "unavailable");
});

test("saveStoredLog detects cross-tab conflicts, quota error variants, and unavailable storage", () => {
    const storage = createMemoryStorage();
    const initial = { active: null, history: [] };
    const firstSave = saveStoredLog(storage, initial, null);
    assert.equal(firstSave.ok, true);

    // Another tab updates storage concurrently
    const external = JSON.stringify({
        active: null,
        history: [{ id: "ext-1", dayIndex: 0, name: "Day 1", program: "P", startedAt: 10, finishedAt: 20, sets: [] }],
    });
    storage.setItem(STORAGE_KEY, external);

    const conflict = saveStoredLog(storage, initial, firstSave.ok ? firstSave.raw : null);
    assert.equal(conflict.ok, false);
    if (!conflict.ok) {
        assert.equal(conflict.reason, "conflict");
        if (conflict.reason === "conflict") {
            assert.equal(conflict.currentRaw, external);
        }
    }
    assert.equal(storage.getItem(STORAGE_KEY), external);

    const makeQuotaStorage = err => ({
        getItem() { return null; },
        setItem() { throw err; },
        removeItem() {},
    });

    const quotaErr = Object.assign(new Error("Quota exceeded"), { name: "QuotaExceededError" });
    const firefoxErr = Object.assign(new Error("NS quota"), { name: "NS_ERROR_DOM_QUOTA_REACHED" });
    const code22Err = { code: 22 };
    const code1014Err = { code: 1014 };

    assert.equal(isQuotaError(quotaErr), true);
    assert.equal(isQuotaError(firefoxErr), true);
    assert.equal(isQuotaError(code22Err), true);
    assert.equal(isQuotaError(code1014Err), true);
    assert.equal(isQuotaError(new Error("SecurityError")), false);

    assert.deepEqual(saveStoredLog(makeQuotaStorage(quotaErr), initial, null), { ok: false, reason: "quota" });
    assert.deepEqual(saveStoredLog(makeQuotaStorage(firefoxErr), initial, null), { ok: false, reason: "quota" });
    assert.deepEqual(saveStoredLog(makeQuotaStorage(code22Err), initial, null), { ok: false, reason: "quota" });

    const unavailableResult = saveStoredLog(null, initial, null);
    assert.deepEqual(unavailableResult, { ok: false, reason: "unavailable" });
});

test("persists, clamps, and safely falls back on corrupt rest timer preferences", () => {
    const storage = createMemoryStorage();
    assert.equal(loadRestSeconds(storage), DEFAULT_REST_SECONDS);
    assert.equal(saveRestSeconds(storage, 90), 90);
    assert.equal(loadRestSeconds(storage), 90);
    assert.equal(saveRestSeconds(storage, 5), 15);
    assert.equal(saveRestSeconds(storage, 9999), 600);

    storage.setItem(REST_PREF_KEY, "not-a-number");
    assert.equal(loadRestSeconds(storage), DEFAULT_REST_SECONDS);
    storage.setItem(REST_PREF_KEY, "5");
    assert.equal(loadRestSeconds(storage), DEFAULT_REST_SECONDS);
    storage.setItem(REST_PREF_KEY, "9999");
    assert.equal(loadRestSeconds(storage), DEFAULT_REST_SECONDS);
});

test("caches and restores validated workout program and ignores corrupt cache entries", () => {
    const storage = createMemoryStorage();
    assert.equal(saveCachedProgram(storage, sampleProgram, sampleMaxes), true);

    const restored = loadCachedProgram(storage);
    assert.deepEqual(restored, { program: sampleProgram, trainingMaxes: sampleMaxes });

    storage.setItem(PROGRAM_CACHE_KEY, "{bad-json");
    assert.equal(loadCachedProgram(storage), null);

    storage.setItem(PROGRAM_CACHE_KEY, JSON.stringify({ program: { title: "", days: [] }, trainingMaxes: [] }));
    assert.equal(loadCachedProgram(storage), null);
});

test("resolveBootData preserves cached training maxes on partial fetch failure and handles offline/corrupt cases", () => {
    const cached = { program: sampleProgram, trainingMaxes: sampleMaxes };
    const updatedProgram = {
        title: "Updated Program",
        days: [{ name: "Day 1", workouts: [{ exerciseName: "Squat", sets: [{ reps: 6, isAmrap: false }] }] }],
    };

    // Both fresh fetches succeed
    const fresh = resolveBootData(
        { ok: true, value: updatedProgram },
        { ok: true, value: { exercises: [{ exerciseName: "Squat", weight: 250 }] } },
        cached,
    );
    assert.equal(fresh.ok, true);
    if (fresh.ok) {
        assert.equal(fresh.program.title, "Updated Program");
        assert.equal(fresh.trainingMaxes[0].weight, 250);
        assert.equal(fresh.shouldCache, true);
        assert.equal(fresh.bootNotice, undefined);
    }

    // Program succeeds, onerepmax.json network failure -> retains cached trainingMaxes instead of wiping with []
    const partialNetwork = resolveBootData(
        { ok: true, value: updatedProgram },
        { ok: false, error: new Error("Network down") },
        cached,
    );
    assert.equal(partialNetwork.ok, true);
    if (partialNetwork.ok) {
        assert.equal(partialNetwork.program.title, "Updated Program");
        assert.deepEqual(partialNetwork.trainingMaxes, sampleMaxes);
        assert.equal(partialNetwork.shouldCache, true);
        assert.match(partialNetwork.bootNotice ?? "", /cached training maxes/i);
    }

    // Program succeeds, onerepmax.json invalid schema -> retains cached trainingMaxes
    const partialInvalid = resolveBootData(
        { ok: true, value: updatedProgram },
        { ok: true, value: { exercises: "invalid" } },
        cached,
    );
    assert.equal(partialInvalid.ok, true);
    if (partialInvalid.ok) {
        assert.deepEqual(partialInvalid.trainingMaxes, sampleMaxes);
        assert.match(partialInvalid.bootNotice ?? "", /cached training maxes/i);
    }

    // Program invalid -> falls back to cached program without overwriting cache
    const invalidProgram = resolveBootData(
        { ok: true, value: { bad: true } },
        { ok: true, value: { exercises: sampleMaxes } },
        cached,
    );
    assert.equal(invalidProgram.ok, true);
    if (invalidProgram.ok) {
        assert.equal(invalidProgram.program.title, "Offline Test");
        assert.equal(invalidProgram.shouldCache, false);
    }

    // Offline with cache -> offline fallback
    const offlineCached = resolveBootData(
        { ok: false, error: new Error("Offline") },
        { ok: false, error: new Error("Offline") },
        cached,
    );
    assert.equal(offlineCached.ok, true);
    if (offlineCached.ok) {
        assert.equal(offlineCached.shouldCache, false);
        assert.match(offlineCached.bootNotice ?? "", /offline mode/i);
    }

    // Offline without cache -> fatal error
    const offlineFatal = resolveBootData(
        { ok: false, error: new Error("Timed out loading /workouts/current.json.") },
        { ok: false, error: new Error("Offline") },
        null,
    );
    assert.equal(offlineFatal.ok, false);
    if (!offlineFatal.ok) {
        assert.match(offlineFatal.message, /Timed out/);
    }
});

test("parseBackupImport validates size, JSON syntax, backup structure, empty history, and valid backups", () => {
    const oversized = parseBackupImport("x".repeat(200), 100);
    assert.equal(oversized.ok, false);
    if (!oversized.ok) assert.equal(oversized.reason, "too_large");

    const invalidJson = parseBackupImport("{broken");
    assert.equal(invalidJson.ok, false);
    if (!invalidJson.ok) assert.equal(invalidJson.reason, "invalid_json");

    const wrongShape = parseBackupImport(JSON.stringify({ hello: "world" }));
    assert.equal(wrongShape.ok, false);
    if (!wrongShape.ok) assert.equal(wrongShape.reason, "invalid_format");

    const emptyHistory = parseBackupImport(JSON.stringify({ active: null, history: [] }));
    assert.equal(emptyHistory.ok, false);
    if (!emptyHistory.ok) assert.equal(emptyHistory.reason, "empty");

    const valid = parseBackupImport(JSON.stringify({
        active: null,
        history: [{
            id: "s1",
            dayIndex: 0,
            name: "Day 1",
            program: "P1",
            startedAt: 100,
            finishedAt: 200,
            sets: [
                { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 110, weight: 100, reps: 5, rir: 2 },
                { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 120, weight: 105, reps: 5, rir: 2 },
            ],
        }],
    }));
    assert.equal(valid.ok, true);
    if (valid.ok) {
        assert.equal(valid.history.length, 1);
        assert.equal(valid.history[0].sets.length, 1);
        assert.equal(valid.history[0].sets[0].weight, 105);
        assert.equal(valid.active, null);
    }

    const activeOnly = parseBackupImport(JSON.stringify({
        active: {
            id: "act-1",
            dayIndex: 0,
            name: "Day 1",
            program: "P1",
            startedAt: 100,
            finishedAt: null,
            exerciseIndex: 0,
            drafts: {},
            sets: [
                { exercise: "Squat", setId: "day0-workout0-set0", number: 1, warmup: false, loggedAt: 110, weight: 100, reps: 5, rir: 2 },
            ],
        },
        history: [],
    }));
    assert.equal(activeOnly.ok, true);
    if (activeOnly.ok) {
        assert.equal(activeOnly.history.length, 0);
        assert.equal(activeOnly.active?.id, "act-1");
        assert.equal(activeOnly.active?.sets.length, 1);
    }
});

function createMemoryCookieStore(initial = "") {
    const jar = new Map();
    if (initial) {
        for (const pair of initial.split(";")) {
            const idx = pair.indexOf("=");
            if (idx > 0) jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
        }
    }
    return {
        jar,
        lastWrite: "",
        read() {
            return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
        },
        write(cookie) {
            this.lastWrite = cookie;
            const [first, ...attrs] = cookie.split(";").map(s => s.trim());
            const eq = first.indexOf("=");
            if (eq <= 0) return;
            const key = first.slice(0, eq);
            const val = first.slice(eq + 1);
            const expired = attrs.some(a => a.toLowerCase() === "max-age=0");
            if (expired) jar.delete(key);
            else jar.set(key, val);
        },
    };
}

test("cycle progress persists to both localStorage and cookie, falls back cleanly, and picks newest", () => {
    const storage = createMemoryStorage();
    const cookies = createMemoryCookieStore("other=123");
    const entry = {
        program: "V10 Lower Upper Chest-Back",
        dayIndex: 4,
        dayName: "Cycle 2 · B Upper",
        completedAt: 1700000000000,
    };

    assert.equal(loadCycleProgress(storage, cookies), null);
    assert.equal(saveCycleProgress(storage, cookies, entry), true);
    assert.match(cookies.lastWrite, new RegExp(`^${CYCLE_COOKIE_NAME}=`));
    assert.match(cookies.lastWrite, /SameSite=Lax/);
    assert.deepEqual(loadCycleProgress(storage, cookies), entry);

    // Cookie survives when localStorage is cleared or unavailable
    storage.removeItem(CYCLE_PROGRESS_KEY);
    assert.deepEqual(loadCycleProgress(storage, cookies), entry);
    assert.deepEqual(loadCycleProgress(null, cookies), entry);

    // Newer localStorage entry overrides older cookie entry
    const newer = { ...entry, dayIndex: 5, dayName: "Cycle 2 · C Chest and Back", completedAt: 1700000050000 };
    saveCycleProgress(storage, null, newer);
    assert.deepEqual(loadCycleProgress(storage, cookies), newer);

    // Newer cookie entry overrides older localStorage entry
    const newest = { ...entry, dayIndex: 6, dayName: "Cycle 3 · A Lower", completedAt: 1700000100000 };
    saveCycleProgress(null, cookies, newest);
    assert.deepEqual(loadCycleProgress(storage, cookies), newest);

    // Corrupt cookie and invalid payloads are ignored safely
    const badCookies = createMemoryCookieStore(`${CYCLE_COOKIE_NAME}=%E0%A4%A`);
    assert.equal(loadCycleProgress(null, badCookies), null);
    assert.equal(saveCycleProgress(storage, cookies, { program: "", dayIndex: 0, dayName: "A", completedAt: 100 }), false);
    assert.equal(saveCycleProgress(storage, cookies, { program: "P", dayIndex: -1, dayName: "A", completedAt: 100 }), false);

    // Clear removes from both stores
    clearCycleProgress(storage, cookies);
    assert.equal(loadCycleProgress(storage, cookies), null);
});
