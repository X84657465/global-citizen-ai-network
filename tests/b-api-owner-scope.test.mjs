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

test("AI chat loads only a conversation and history owned by the authenticated member", () => {
  assert.match(
    aiChat,
    /from\("conversations"\)[\s\S]*?\.eq\("id", conversationId\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/,
  );
  assert.match(
    aiChat,
    /from\("messages"\)[\s\S]*?\.eq\("conversation_id", conversationId\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/,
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

test("message creation verifies the parent conversation owner and fails closed before insert", () => {
  const post = exportedFunction(conversationMessages, "POST");
  const conversationLookup = post.indexOf('.from("conversations")');
  const ownerScope = post.indexOf('.eq("owner_id", auth.user.id)', conversationLookup);
  const failClosed = post.indexOf("if (conversationError || !conversation)", ownerScope);
  const insert = post.indexOf('.insert({ conversation_id: id, owner_id: auth.user.id');

  assert.notEqual(conversationLookup, -1, "missing parent conversation lookup");
  assert.ok(ownerScope > conversationLookup, "parent conversation lookup must be owner-scoped");
  assert.ok(failClosed > ownerScope, "missing/foreign conversations and lookup errors must fail closed");
  assert.ok(insert > failClosed, "message insert must happen only after parent ownership is verified");
});

test("conversation creation and reassignment reject foreign or archived projects before mutation", () => {
  const post = exportedFunction(conversationsCollection, "POST");
  const patch = exportedFunction(conversationItem, "PATCH");

  for (const [name, handler, mutation] of [
    ["create", post, '.insert({ owner_id: auth.user.id'],
    ["reassign", patch, '.update({ project_id: projectId })'],
  ]) {
    const projectLookup = handler.indexOf('.from("projects")');
    const ownerScope = handler.indexOf('.eq("owner_id", auth.user.id)', projectLookup);
    const activeProjectGuard = handler.indexOf('.is("archived_at", null)', ownerScope);
    const failClosed = handler.indexOf("if (projectError || !project)", activeProjectGuard);
    const write = handler.indexOf(mutation, failClosed);

    assert.notEqual(projectLookup, -1, `${name}: missing project ownership lookup`);
    assert.ok(ownerScope > projectLookup, `${name}: project lookup must be scoped to the authenticated owner`);
    assert.ok(activeProjectGuard > ownerScope, `${name}: archived projects must be excluded`);
    assert.ok(failClosed > activeProjectGuard, `${name}: lookup errors and missing/foreign projects must fail closed`);
    assert.ok(write > failClosed, `${name}: conversation mutation must happen only after project ownership is verified`);
  }
});

test("AI chat rejects a missing or foreign conversation before reading history or starting billable work", () => {
  const post = exportedFunction(aiChat, "POST");
  const conversationLookup = post.indexOf('.from("conversations")');
  const ownerScope = post.indexOf('.eq("owner_id", auth.user.id)', conversationLookup);
  const failClosed = post.indexOf("if (conversationError || !conversation)", ownerScope);
  const historyRead = post.indexOf('.from("messages")', failClosed);
  const adminClient = post.indexOf("createAdminClient()", failClosed);
  const claim = post.indexOf('rpc("claim_ai_request"', failClosed);
  const providerCall = post.indexOf('fetch(`${config.baseUrl}/chat/completions`', failClosed);

  assert.notEqual(conversationLookup, -1, "missing conversation ownership lookup");
  assert.ok(ownerScope > conversationLookup, "AI chat must scope the conversation to the authenticated owner");
  assert.ok(failClosed > ownerScope, "missing/foreign conversations and lookup errors must fail closed");
  assert.ok(historyRead > failClosed, "history must not be read before conversation ownership is verified");
  assert.ok(adminClient > failClosed, "privileged database client must not be created before ownership is verified");
  assert.ok(claim > failClosed, "AI request claim must not occur before ownership is verified");
  assert.ok(providerCall > failClosed, "provider request must not occur before ownership is verified");
});
