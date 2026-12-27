import { runBehaviorTraces } from "./behavior-traces/cli";
import { BehaviorTraceError } from "./behavior-traces/contract";

try {
  console.log(await runBehaviorTraces(process.argv.slice(2)));
} catch (error) {
  if (!(error instanceof BehaviorTraceError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
