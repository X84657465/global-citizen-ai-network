import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const projectsCollection = source("../app/api/projects/route.ts");
const projectItem = source("../app/api/projects/[id]/route.ts");
const conversationsCollection = source("../app/api/conversations/route.ts");
const conversationItem = source("../app/api/conversations/[id]/route.ts");
const conversationMessages = source("../app/api/conversations/[id]/messages/route.ts");
const aiChat = source("../app/api/ai/chat/route.ts");

function exportedFunction(input, name, nextName) {
  const start = input.indexOf(`export async function ${name}`);
  assert.notEqual(start, -1, `missing ${name} handler`);
  const end = nextName ? input.indexOf(`export async function ${nextName}`, start) : input.length;
  return input.slice(start, end === -1 ? input.length : end);
}

test("project collection reads and creates are scoped to the authenticated owner", () => {
  const get = exportedFunction(projectsCollection, "GET", "POST");
  const post = exportedFunction(projectsCollection, "POST");
  assert.match(get, /\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(post, /insert\(\{ owner_id: auth\.user\.id,/);
});

test("project update and delete mutations require the authenticated owner", () => {
  const patch = exportedFunction(projectItem, "PATCH", "DELETE");
  const remove = exportedFunction(projectItem, "DELETE");
  assert.match(patch, /\.eq\("id", id\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(remove, /\.eq\("id", id\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/);
});

test("conversation collection and item mutations remain owner-scoped", () => {
  const get = exportedFunction(conversationsCollection, "GET", "POST");
  const post = exportedFunction(conversationsCollection, "POST");
  const patch = exportedFunction(conversationItem, "PATCH");
  assert.match(get, /\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(post, /insert\(\{ owner_id: auth\.user\.id,/);
  assert.match(patch, /\.eq\("owner_id", auth\.user\.id\)/);
});

test("AI chat loads only a conversation owned by the authenticated member", () => {
  assert.match(
    aiChat,
    /from\("conversations"\)[\s\S]*?\.eq\("id", conversationId\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/,
  );
});


test("conversation message history reads are scoped to both conversation and authenticated owner", () => {
  const get = exportedFunction(conversationMessages, "GET", "POST");
  assert.match(get, /\.eq\("conversation_id", id\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/);
});

test("conversation message creation always stamps the authenticated owner", () => {
  const post = exportedFunction(conversationMessages, "POST");
  assert.match(post, /insert\(\{ conversation_id: id, owner_id: auth\.user\.id, role: "user", content \}\)/);
});
