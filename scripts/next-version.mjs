// Picks the version of the next release from the tags that exist.
//   node scripts/next-version.mjs <patch|minor|major> [--auto] < tags.txt
//   node scripts/next-version.mjs v0.2.0-beta.3 < tags.txt
// Prints beta=0.2.0-beta.101 for $GITHUB_OUTPUT. With --auto it never goes below a beta that is
// already out, because whoever runs that beta would not get the new one. With --auto --close it
// also starts the next version when the betas of the current one are closed (see isClosed).
//   node scripts/next-version.mjs since [--close] < tags.txt
// Prints the tag whose later changes decide the step of an automatic beta, or nothing.
//   node scripts/next-version.mjs promote < tags.txt
// Prints the betas that can become stable, newest first, as "0.2.0-beta.3 0.2.0", or nothing.
// A line of tags.txt is a tag, for --close followed by its time in seconds:
//   git for-each-ref --format='%(refname:short) %(creatordate:unix)' refs/tags
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;
const BETA = /^v(\d+)\.(\d+)\.(\d+)-beta\.([1-9]\d*)$/;
/**
 * The number of the first beta of a version. The releases page of GitHub sorts tags as text, which
 * puts beta.9 above beta.12, so every beta has three digits. Semver does not allow beta.009.
 */
const FIRST_BETA = 101;
/** How long a version gets new betas. */
const LINE_SECONDS = 24 * 3600;

const read = (pattern, tags) =>
  tags
    .map((t) => pattern.exec(t))
    .filter(Boolean)
    .map((m) => m.slice(1).map(Number))
    .sort((a, b) => compare(b, a));

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
}

/** Orders versions such as 0.2.0-beta.3 and 0.2.0; a stable version comes after its betas. */
export function compareVersions(a, b) {
  const numbers = (version) => {
    const [base, beta] = version.split("-beta.");
    return [...base.split(".").map(Number), beta ? Number(beta) : Infinity];
  };
  return compare(numbers(a), numbers(b));
}

/** The newest beta that is newer than every stable release, as numbers. */
function openBeta(tags) {
  const [beta] = read(BETA, tags);
  const [released] = read(STABLE, tags);
  return beta && (!released || compare(beta.slice(0, 3), released) > 0)
    ? beta
    : null;
}

/**
 * The last beta of every version that is newer than the last stable release, newest first. Only a
 * last beta can become stable: 0.2.0 counts as newer than all betas of 0.2.0, so made from an
 * earlier one it would take people on a later one back to older code.
 */
export function promotable(tags) {
  const [released] = read(STABLE, tags);
  const last = new Map();
  for (const beta of read(BETA, tags)) {
    const stable = beta.slice(0, 3).join(".");
    if (released && compare(beta.slice(0, 3), released) <= 0) continue;
    if (!last.has(stable)) last.set(stable, `${stable}-beta.${beta[3]}`);
  }
  return [...last].map(([stable, beta]) => ({ beta, stable }));
}

/**
 * Whether the newest version has had betas for a day. The next beta then gets a higher version, so
 * the last beta of this one can grow old enough for stable while new betas keep coming out.
 * `times` has the time of every tag, in seconds.
 */
export function isClosed(tags, times, now) {
  const open = openBeta(tags);
  if (!open) return false;
  const first = read(BETA, tags)
    .filter((b) => compare(b.slice(0, 3), open.slice(0, 3)) === 0)
    .at(-1);
  const time = times.get(`v${first.slice(0, 3).join(".")}-beta.${first[3]}`);
  return now - time >= LINE_SECONDS;
}

/** The tag of the version the next beta counts on from: the last one that gets no more betas. */
export function versionBefore(tags, closed = false) {
  const open = openBeta(tags)?.slice(0, 3);
  const [beta] = read(BETA, tags).filter(
    (b) => !open || closed || compare(b.slice(0, 3), open) < 0,
  );
  const [released] = read(STABLE, tags);
  if (released && (!beta || compare(released, beta.slice(0, 3)) >= 0))
    return `v${released.join(".")}`;
  return beta ? `v${beta.slice(0, 3).join(".")}-beta.${beta[3]}` : null;
}

export function nextBeta(want, tags, auto = false, closed = false) {
  const pushed = BETA.exec(want);
  if (pushed) {
    const stable = pushed.slice(1, 4).join(".");
    if (tags.includes(`v${stable}`))
      throw new Error(`v${stable} is already released`);
    return want.slice(1);
  }
  if (!["patch", "minor", "major"].includes(want))
    throw new Error(`Not a version or a step: ${want}`);
  const before = versionBefore(tags, closed)
    ?.match(/\d+/g)
    .slice(0, 3)
    .map(Number);
  let next = [0, 1, 0];
  if (before) {
    const [major, minor, patch] = before;
    next = {
      patch: [major, minor, patch + 1],
      minor: [major, minor + 1, 0],
      major: [major + 1, 0, 0],
    }[want];
  }
  const open = openBeta(tags)?.slice(0, 3);
  if (auto && open && compare(open, next) > 0) next = open;
  const last = read(BETA, tags).find((b) => compare(b.slice(0, 3), next) === 0);
  return `${next.join(".")}-beta.${last ? last[3] + 1 : FIRST_BETA}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lines = readFileSync(0, "utf8").split("\n").filter((l) => l.trim());
  const times = new Map(
    lines.map((line) => {
      const [tag, time] = line.trim().split(/\s+/);
      return [tag, Number(time)];
    }),
  );
  const tags = [...times.keys()];
  const [want = "", ...flags] = process.argv.slice(2);
  const closed =
    flags.includes("--close") && isClosed(tags, times, Date.now() / 1000);
  if (want === "promote") {
    for (const { beta, stable } of promotable(tags))
      console.log(`${beta} ${stable}`);
  } else if (want === "since") {
    const tag = versionBefore(tags, closed);
    if (tag) console.log(tag);
  } else
    console.log(
      `beta=${nextBeta(want, tags, flags.includes("--auto"), closed)}`,
    );
}
