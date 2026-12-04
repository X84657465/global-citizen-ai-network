import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const conversationsPath = fileURLToPath(new URL("../app/api/conversations/route.ts", import.meta.url));
const chatPath = fileURLToPath(new URL("../app/api/ai/chat/route.ts", import.meta.url));
const conversationsSource = readFileSync(conversationsPath, "utf8");
const chatSource = readFileSync(chatPath, "utf8");

test("conversation collection reads are explicitly scoped to the authenticated owner", () => {
  assert.match(conversationsSource, /export async function GET\(\)/);
  assert.match(
    conversationsSource,
    /\.from\("conversations"\)[\s\S]*?\.select\("id,project_id,title,created_at,updated_at"\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/,
  );
});

test("AI chat resolves the conversation only within the authenticated owner", () => {
  assert.match(
    chatSource,
    /\.from\("conversations"\)[\s\S]*?\.select\("id,project_id"\)[\s\S]*?\.eq\("id", conversationId\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)[\s\S]*?\.maybeSingle\(\)/,
  );
});

test("AI chat history reads are explicitly scoped to both conversation and owner", () => {
  assert.match(
    chatSource,
    /\.from\("messages"\)[\s\S]*?\.select\("role,content"\)[\s\S]*?\.eq\("conversation_id", conversationId\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)[\s\S]*?\.limit\(20\)/,
  );
});
