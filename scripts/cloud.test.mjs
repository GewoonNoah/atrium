import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const script = (name) =>
  resolve(import.meta.dirname, name).replaceAll("\\", "/");
const SHA = "a".repeat(40);

const live = (items) =>
  spawnSync(process.execPath, [script("cloud-live.mjs")], {
    input: JSON.stringify({ items }),
    encoding: "utf8",
  });

test("the live version is the one that counts, not the newest upload", () => {
  const failed = { status: "failed", commit: { sha: "b".repeat(40) } };
  assert.equal(
    live([failed, { status: "live", commit: { sha: SHA } }]).stdout.trim(),
    SHA,
  );
  assert.equal(
    live([{ status: "live", commit: null }]).stdout.trim(),
    "unknown",
  );
  assert.equal(live([failed]).status, 1);
});

let repo;
const at = {};
const git = (...args) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
    {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_COMMITTER_DATE: git.date,
        GIT_AUTHOR_DATE: git.date,
      },
    },
  ).trim();
const commit = (name, file, day) => {
  git.date = `2026-01-0${day}T00:00:00Z`;
  mkdirSync(join(repo, "core"), { recursive: true });
  writeFileSync(join(repo, file), name);
  git("add", "-A");
  git("commit", "-q", "--no-gpg-sign", "-m", name);
  at[name] = git("rev-parse", "HEAD");
};
const pick = (commit, byHand = "false") =>
  spawnSync("sh", [script("cloud-pick.sh"), commit, byHand], {
    cwd: repo,
    encoding: "utf8",
  });

before(() => {
  repo = mkdtempSync(join(tmpdir(), "cloud-"));
  git("init", "-q", "-b", "main");
  commit("first", "core/a.go", 1);
  commit("second", "core/a.go", 2);
  commit("tests", "core/a_test.go", 3);
  git("tag", "v0.2.0-beta.101");
  commit("later", "core/a.go", 4);
  git("tag", "v0.1.0"); // a stable version is not looked at
});
after(() => rmSync(repo, { recursive: true, force: true }));

test("takes the newest beta when the core changed", () => {
  const { stdout, status } = pick(at.first);
  assert.equal(status, 0);
  assert.equal(stdout, `go=true\nsha=${at.tests}\nversion=0.2.0-beta.101\n`);
});

test("leaves the cloud alone when only tests changed", () => {
  assert.equal(pick(at.second).stdout, "go=false\n");
  assert.equal(pick(at.tests).stdout, "go=false\n");
});

test("never goes back, also not by hand", () => {
  assert.equal(pick(at.later).status, 1);
  assert.equal(pick(at.later, "true").status, 1);
});

test("replaces a version that was uploaded by hand only when asked", () => {
  assert.equal(pick("unknown").status, 1);
  assert.match(pick("unknown", "true").stdout, /^go=true/);
});
