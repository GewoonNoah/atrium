// Prints the commit of the version of Atrium in the cloud that is live, for cloud.yml:
//   infaris-guard hosting deploys --site <id> --json | node scripts/cloud-live.mjs
// Prints "unknown" for a version that was uploaded by hand, because that has no commit.
import { readFileSync } from "node:fs";

const { items } = JSON.parse(readFileSync(0, "utf8"));
const live = items.find((d) => d.status === "live");
if (!live) {
  console.error("No version is live.");
  process.exit(1);
}
const sha = live.commit?.sha ?? live.commit;
console.log(/^[0-9a-f]{40}$/.test(sha ?? "") ? sha : "unknown");
