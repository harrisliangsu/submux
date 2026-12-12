// Run generated modules outside the benchmark driver and its login environment.
import fs from "node:fs";
import { COMPOSITE_TASKS } from "../fixtures/order-engine-builder.mjs";

const { id, responseText } = JSON.parse(fs.readFileSync(0, "utf8"));
const task = COMPOSITE_TASKS.find(t => t.id === id);
const grade = await task.grade({ cwd: process.cwd(), responseText });
process.stdout.write(JSON.stringify(grade));
