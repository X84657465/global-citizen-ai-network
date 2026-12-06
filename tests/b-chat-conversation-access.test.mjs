import assert from "node:assert/strict";
import test from "node:test";
import { lookupOwnedChatConversation } from "../lib/ai/chat-conversation-access.ts";

function makeClient({ row = null, error = null } = {}) {
  const calls = [];
  const client = {
    from(table) {
      calls.push(["from", table]);
      return {
        select(columns) {
          calls.push(["select", columns]);
          return this;
        },
        eq(column, value) {
          calls.push(["eq", column, value]);
          return this;
        },
        async maybeSingle() {
          calls.push(["maybeSingle"]);
          return { data: row, error };
        },
      };
    },
  };
  return { client, calls };
}

test("a member can resolve their own chat conversation", async () => {
  const memberA = "member-a";
  const conversationA = { id: "conversation-a", project_id: "project-a" };
  const { client, calls } = makeClient({ row: conversationA });

  const result = await lookupOwnedChatConversation(client, memberA, conversationA.id);

  assert.deepEqual(result, { authorized: true, conversation: conversationA });
  assert.deepEqual(calls, [
    ["from", "conversations"],
    ["select", "id,project_id"],
    ["eq", "id", "conversation-a"],
    ["eq", "owner_id", memberA],
    ["maybeSingle"],
  ]);
});

test("member A cannot resolve member B's conversation", async () => {
  const { client, calls } = makeClient({ row: null });

  const result = await lookupOwnedChatConversation(client, "member-a", "conversation-b");

  assert.deepEqual(result, { authorized: false, conversation: null });
  assert.ok(calls.some((call) => call[0] === "eq" && call[1] === "owner_id" && call[2] === "member-a"));
  assert.equal(calls.at(-1)[0], "maybeSingle");
});

test("conversation lookup errors fail closed as the same authorization denial", async () => {
  const { client } = makeClient({ error: new Error("database unavailable") });

  const result = await lookupOwnedChatConversation(client, "member-a", "conversation-b");

  assert.deepEqual(result, { authorized: false, conversation: null });
});

test("a lookup error cannot authorize even if a client returns a row", async () => {
  const { client } = makeClient({
    row: { id: "conversation-b", project_id: "project-b" },
    error: new Error("inconsistent lookup result"),
  });

  const result = await lookupOwnedChatConversation(client, "member-a", "conversation-b");

  assert.deepEqual(result, { authorized: false, conversation: null });
});
