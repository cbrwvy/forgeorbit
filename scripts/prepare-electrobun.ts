import { prepareDevkit, verifiedSdkRoot } from "./electrobun-sdk.ts";
const project = process.cwd();
prepareDevkit(project, verifiedSdkRoot(project));
console.log("Verified Electrobun 2.0.8 / Hutch 0.31.0 / Bun 1.4.4");
