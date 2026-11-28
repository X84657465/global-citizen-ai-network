import test from "node:test";
import assert from "node:assert/strict";
import { nextPlannerTask, plannerIssueBody } from "../lib/agent-factory-policy.mjs";

test("automatic planner candidates stay within the Agent Factory V2 scope", () => {
  const titles = [];
  const candidates = [];
  for (let index = 0; index < 10; index += 1) {
    const candidate = nextPlannerTask(titles);
    if (!candidate) break;
    candidates.push(candidate);
    titles.push(candidate.title);
  }

  assert.ok(candidates.length > 0);
  assert.equal(candidates.length, 3);
  for (const candidate of candidates) {
    assert.match(candidate.title, /\[AI Task\] Factory:/);
    assert.match(candidate.goal, /Agent Factory V2/i);
    assert.ok(candidate.paths.length > 0);
    for (const path of candidate.paths) {
      assert.match(path, /^(tests|docs)\//);
    }
    assert.doesNotMatch(
      [candidate.title, candidate.goal, ...candidate.paths].join(" "),
      /product UI|member workspace|billing|contribution|revenue|release.?gate|security evidence/i,
    );
  }
});

test("planner title de-duplication is case-insensitive and finite candidates exhaust to null", () => {
  const first = nextPlannerTask();
  assert.ok(first);
  assert.equal(nextPlannerTask([first.title.toUpperCase()]).title, nextPlannerTask().title === first.title
    ? null
    : nextPlannerTask([first.title]).title);

  const titles = [];
  let next;
  while ((next = nextPlannerTask(titles))) {
    assert.equal(titles.some((title) => title.toLowerCase() === next.title.toLowerCase()), false);
    titles.push(next.title);
  }
  assert.equal(titles.length, 3);
  assert.equal(nextPlannerTask(titles), null);
});

test("planner-generated issue retains the marker and four required sections", () => {
  const body = plannerIssueBody(nextPlannerTask());
  assert.match(body, /<!-- ai-task-generated-by-planner -->/);
  assert.match(body, /## Goal/);
  assert.match(body, /## Allowed paths/);
  assert.match(body, /## Acceptance criteria/);
  assert.match(body, /## Explicit exclusions/);
});
