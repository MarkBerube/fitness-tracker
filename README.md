# Fitness Tracker

A mobile-first strength training log built with TypeScript. Start a workout from the included program, record actual weight, reps and reps in reserve (RIR), and get personalized targets for the next working set.

[View the live demo](https://fitness-tracker-murex-two.vercel.app/)

## Privacy model

- The workout and training-max files in `workouts/` are intentionally included in the public project.
- In-progress workouts, logged sets and session history are stored in the visitor's browser with `localStorage`.
- The recommendation model fits on the device. Workout logs stay in the browser.
- There are no accounts, analytics, cookies, databases, or write APIs.
- Vercel project-link metadata and environment files are excluded from Git.

Clearing site data removes your local workout history and in-progress workout.

## Features

- Program day and exercise selection, previous-set comparisons and editable weight, reps and RIR
- Undoable set logging, elapsed and rest timers, and resumable workouts
- Session history with every logged set
- Percentage-based weights, AMRAP targets and bodyweight set support
- On-device strength recommendations from recent working sets and today's effort
- Installable web app manifest
- Zero runtime dependencies

## Strength recommendations

The engine starts with the program targets. Once you log a working set with actual RIR, it fits a regularized, recency-weighted load model for that exercise using sets from the current workout and past sessions. The model uses completed reps plus RIR as an estimate of rep capacity. It can adjust reps at the last weight or suggest a different weight, with a lower cap when a hard set in the current workout indicates fatigue. For bodyweight exercises it adjusts reps at the most recently recorded added weight. Applying a suggestion fills the weight and reps fields so you can still record actual RIR after the set.

Working sets default to a target of 2 RIR, or 1 RIR for AMRAP sets. The model uses working sets with actual RIR. The program sets the number of sets and the baseline reps.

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

- [`workouts/current.json`](workouts/current.json) is the V10 Lower / Upper / Chest and Back program, with three cycles and a deload. Bench press loads are logged in kilograms, and all other exercises use pounds. This program starts with its own workout log.
- [`workouts/onerepmax.json`](workouts/onerepmax.json) provides weights for percentage calculations.
- The other files in `workouts/` are retained program snapshots and templates.

A set accepts `reps`, `isAmrap`, and optional `maxReps`, `rir`, and `percentage` fields. Exercises can explicitly set `bodyweight` to `true` or `false`. Loaded exercises without a prescribed percentage use a blank starting weight. Older programs without `bodyweight` continue to use bodyweight for sets with a missing or zero percentage.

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
│   ├── index.html
│   ├── manifest.webmanifest
│   └── styles.css
├── scripts/               # Build helper and local static server
├── src/
│   ├── app.ts             # UI and browser-only persistence
│   └── core.ts            # Validation and weight calculations
├── tests/core.test.mjs
├── workouts/              # Workout programs and training maxes
└── vercel.json
```

## Deploy to Vercel

Import the repository into Vercel with the framework preset set to **Other**. The included configuration runs `npm run build` and publishes the `public` directory.

## License

[MIT](LICENSE)
