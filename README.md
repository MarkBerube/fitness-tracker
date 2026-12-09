# Fitness Tracker

A mobile-first strength training log built with TypeScript. Start a workout from the included program, record actual weight, reps and reps in reserve (RIR), and get personalized targets for the next working set.

[View the live demo](https://fitness-tracker-murex-two.vercel.app/)

## Privacy model

- The workout and training-max files in `workouts/` are intentionally included in the public project.
- In-progress workouts, logged sets, rest timer preferences, cached program data, last completed cycle progress, and session history are stored in the visitor's browser with `localStorage` and a first-party cookie (`ft_last_cycle`).
- The recommendation model fits on the device. Workout logs stay in the browser.
- JSON backup export and import let you move or back up your history locally without a backend.
- There are no accounts, analytics, databases, or write APIs.
- Vercel project-link metadata and environment files are excluded from Git.

Clearing site data removes your local workout history and in-progress workout. Export a JSON backup in **History** if you want a portable copy.

## Features

- Mobile-first gym logger with 2-tier set cards, 44px+ touch targets, carry-forward weights, and always-visible rep/RIR target cues
- Grouped mobile-friendly program cycle selector with cookie + `localStorage` tracking of your last completed day and next up workout
- Sticky elapsed and adjustable rest countdown timer (`-15s`, `1:00`, `1:30`, `2:00`, `3:00`, `+15s`) with overtime indicator and haptic cue
- Editable logged sets with Cancel edit and rest-timer preservation, plus resumable workouts with cross-tab conflict detection
- Session history with per-exercise estimated 1RM (e1RM), inline delete confirmation, and JSON backup export/import
- Offline program cache fallback so you can keep training on flaky gym connections
- Percentage-based weights, AMRAP targets, and bodyweight / weighted bodyweight set support
- On-device strength recommendations with RIR-aware double progression, conservative upward load caps, and deload/fatigue adjustment
- Installable web app manifest and zero runtime dependencies

## Strength recommendations

The engine starts with the program targets. Once you log a working set with actual RIR, it models fresh session capacity and intra-session readiness separately using an exercise-class modified Epley curve with inverse-variance RIR reliability weighting and 21-day calendar recency decay:

- Holds weight and nudges `+1 rep` on same-RIR weeks (with automatic 2-session stall damping) before stepping up load conservatively (capped at `+5%` upward in `5 lb` / `2.5 kg` increments) with model-projected reps at the new load.
- Prevents light-isolation yo-yoing by expanding reps before steep `+5 lb` jumps and applying step-down hysteresis.
- Applies RIR-gated intra-session fatigue (`0–2 RIR`) without mid-session weight jumps on normal sets or 5/3/1 ramping sets.
- Unifies loadable bodyweight movements (Chin-Ups, Dips) with a privacy-first bodyweight prior while keeping pure core movements (Ab Wheel, Hanging Leg Raises) rep-only.
- Handles deload prescriptions (`-10%` load cap), post-deload resumption, multi-rep-range DUP days, and multi-week layoff moderation automatically.

Working sets default to a target of 2 RIR, or 1 RIR for AMRAP sets. Suggestions automatically pre-fill the next working set's weight and reps so you only need to record actual RIR after the set.

## Run locally

Requirements: Node.js 18 or newer and npm.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

Useful commands:

```bash
npm run build      # Compile TypeScript into public/assets
npm run typecheck  # Check types without emitting files
npm test           # Build and run the Node test suite
npm run check      # Typecheck and test
```

## Workout data

- [`workouts/current.json`](workouts/current.json) is the V10 Lower / Upper / Chest and Back program, with three cycles and a deload. Bench press loads are logged in kilograms, and all other exercises use pounds.
- [`workouts/onerepmax.json`](workouts/onerepmax.json) provides weights for percentage calculations.
- The other files in `workouts/` are retained program snapshots and templates.

A set accepts `reps`, `isAmrap`, and optional `maxReps`, `rir`, and `percentage` fields. Exercises can explicitly set `bodyweight` (`true` or `false`) and `unit` (`"kg"` or `"lb"`). Loaded exercises without a prescribed percentage carry forward your most recent weight for that exercise. Older programs without `bodyweight` continue to use bodyweight for sets with a missing or zero percentage.

```json
{
  "reps": 5,
  "isAmrap": false,
  "percentage": 75
}
```

The build copies these files unchanged into the static site output.

## Project structure

```text
.
├── public/
│   ├── icon.svg
│   ├── index.html
│   ├── manifest.webmanifest
│   └── styles.css
├── scripts/               # Build helper and local static server
├── src/
│   ├── app.ts             # UI orchestration and DOM rendering
│   ├── core.ts            # Validation and percentage weight math
│   ├── session.ts         # Timers, carry-forward, e1RM, and formatting
│   ├── storage.ts         # localStorage sync, backups, and offline boot cache
│   ├── strength.ts        # On-device RIR strength recommendation model
│   └── workout-log.ts     # Workout log parsing, unit conversion, and history merge
├── tests/                 # Node test suite (core, strength, session, storage, serve)
├── workouts/              # Workout programs and training maxes
└── vercel.json
```

## Deploy to Vercel

Import the repository into Vercel with the framework preset set to **Other**. The included configuration runs `npm run build` and publishes the `public` directory.

## License

[MIT](LICENSE)
