import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceDirectory = path.join(projectRoot, "workouts");
const destinationDirectory = path.join(projectRoot, "public", "workouts");

if (!destinationDirectory.startsWith(path.join(projectRoot, "public") + path.sep)) {
    throw new Error("Workout destination escaped the public output directory.");
}

await mkdir(destinationDirectory, { recursive: true });
const [sourceEntries, existingEntries] = await Promise.all([
    readdir(sourceDirectory, { withFileTypes: true }),
    readdir(destinationDirectory, { withFileTypes: true }),
]);
const files = sourceEntries.filter(entry => entry.isFile());
const expectedNames = new Set(files.map(entry => entry.name));

await Promise.all([
    ...existingEntries
        .filter(entry => !expectedNames.has(entry.name))
        .map(entry => rm(path.join(destinationDirectory, entry.name), { recursive: true, force: true })),
    ...files.map(entry => copyFile(
        path.join(sourceDirectory, entry.name),
        path.join(destinationDirectory, entry.name),
    )),
]);

console.log(`Copied ${files.length} workout files into the static output.`);
