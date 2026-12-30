import path from "node:path";
import { runHutch } from "./electrobun-sdk.ts";
import { captureBuild } from "./release-metadata.ts";
import { assertUpdaterContract } from "./updater-sdk-contract.ts";

// Preserve local SDK dev/watch while supplying the same metadata contract.
// Distributable artifacts must use build-native-secure's independent acceptance.
const project = process.cwd();
assertUpdaterContract(project);
const { default: config } = await import(path.join(project, "electrobun.config.ts"));
const metadata = captureBuild(project, "dev", config.app.identifier);
const args = process.argv.slice(2);
if (args.some(arg => arg !== "--watch")) throw new Error("Expected only --watch");
runHutch(project, ["dev", ...args], JSON.stringify(metadata));
