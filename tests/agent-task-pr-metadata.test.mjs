import test from "node:test";
import assert from "node:assert/strict";
import {
  parseAgentTaskIssueNumber,
  trustedTaskPullIssueNumber,
  isAgentTaskBranchForIssue,
} from "../lib/agent-task-pr-metadata.mjs";

test("parses exactly one positive AI task marker", () => {
  assert.equal(parseAgentTaskIssueNumber("Description\\n<!-- ai-task:73 -->\\n"), 73);
  assert.equal(parseAgentTaskIssueNumber("<!-- ai-task:0 -->"), null);
  assert.equal(parseAgentTaskIssueNumber("<!-- ai-task:73 --><!-- ai-task:74 -->"), null);
  assert.equal(parseAgentTaskIssueNumber("no task marker"), null);
});

test("requires the task branch to identify the same issue", () => {
  assert.equal(isAgentTaskBranchForIssue("ai-task/issue-73-a1b2c3d4e5f6", 73), true);
  assert.equal(isAgentTaskBranchForIssue("ai-task/issue-730-a1b2c3d4e5f6", 73), false);
  assert.equal(isAgentTaskBranchForIssue("codex/issue-73-a1b2c3", 73), false);
  assert.equal(isAgentTaskBranchForIssue("ai-task/issue-73-", 73), false);
  assert.equal(isAgentTaskBranchForIssue("ai-task/issue-73-a1b2c3", 73), false);
  assert.equal(isAgentTaskBranchForIssue("ai-task/issue-73-A1B2C3D4E5F6", 73), false);
  assert.equal(isAgentTaskBranchForIssue("ai-task/issue-73-a1b2c3d4e5f6" + String.fromCharCode(10) + "malicious", 73), false);
});

test("trusted task PR evidence binds author, repositories, base and exact marker branch", () => {
  const pull = { body: "<!-- ai-task:73 -->", user: {login:"github-actions[bot]"}, head: {ref:"ai-task/issue-73-a1b2c3d4e5f6",repo:{full_name:"owner/repo"}}, base:{ref:"main",repo:{full_name:"owner/repo"}} };
  assert.equal(trustedTaskPullIssueNumber(pull,"owner/repo"),73);
  assert.equal(trustedTaskPullIssueNumber({...pull,user:{login:"OWNER"}},"owner/repo"),73);
  for (const bad of [
    {...pull,user:{login:"outsider"}},
    {...pull,head:{...pull.head,repo:{full_name:"outsider/repo"}}},
    {...pull,head:{...pull.head,ref:"ai-task/issue-74-a1b2c3d4e5f6"}},
    {...pull,base:{...pull.base,ref:"other"}},
    {...pull,base:{...pull.base,repo:{full_name:"other/repo"}}},
    {...pull,body:"<!-- ai-task:73 --><!-- ai-task:74 -->"},
    {...pull,head:null},
  ]) assert.equal(trustedTaskPullIssueNumber(bad,"owner/repo"),null);
});
