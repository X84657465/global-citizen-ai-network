import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const conversationsPath = fileURLToPath(new URL("../app/api/conversations/route.ts", import.meta.url));
const chatPath = fileURLToPath(new URL("../app/api/ai/chat/route.ts", import.meta.url));
const conversationsSource = readFileSync(conversationsPath, "utf8");
const chatSource = readFileSync(chatPath, "utf8");

/**
 * Return exactly one Supabase query chain. Stopping at the first semicolon
 * prevents an owner predicate from a later query from satisfying this test.
 */
function queryChain(source, table, occurrence = 0) {
  const marker = `.from("${table}")`;
  let start = -1;
  let cursor = 0;

  for (let index = 0; index <= occurrence; index += 1) {
    start = source.indexOf(marker, cursor);
    assert.notEqual(start, -1, `expected query ${occurrence + 1} for table ${table}`);
    cursor = start + marker.length;
  }

  const end = source.indexOf(";", start);
  assert.notEqual(end, -1, `expected query for table ${table} to terminate`);
  return source.slice(start, end);
}

test("conversation collection reads are explicitly scoped to the authenticated owner", () => {
  assert.match(conversationsSource, /export async function GET\(\)/);
  const collectionRead = queryChain(conversationsSource, "conversations", 0);
  assert.match(collectionRead, /^\.from\("conversations"\)/);
  assert.match(collectionRead, /\.select\("id,project_id,title,created_at,updated_at"\)/);
  assert.match(collectionRead, /\.eq\("owner_id", auth\.user\.id\)/);
});

const conversationAccessPath = fileURLToPath(new URL("../lib/ai/chat-conversation-access.ts", import.meta.url));
const conversationAccessSource = readFileSync(conversationAccessPath, "utf8");

test("AI chat delegates conversation ownership lookup to the tested access guard", () => {
  const conversationLookup = queryChain(conversationAccessSource, "conversations");
  assert.match(conversationLookup, /^\.from\("conversations"\)/);
  assert.match(conversationLookup, /\.select\("id,project_id"\)/);
  assert.match(conversationLookup, /\.eq\("id", conversationId\)/);
  assert.match(conversationLookup, /\.eq\("owner_id", ownerId\)/);
  assert.match(conversationLookup, /\.maybeSingle\(\)/);
  assert.match(chatSource, /lookupOwnedChatConversation\(\s*auth\.supabase,\s*auth\.user\.id,\s*conversationId,\s*\)/);
});

test("AI chat history reads are explicitly scoped to both conversation and owner", () => {
  const historyLookup = queryChain(chatSource, "messages");
  assert.match(historyLookup, /^\.from\("messages"\)/);
  assert.match(historyLookup, /\.select\("role,content"\)/);
  assert.match(historyLookup, /\.eq\("conversation_id", conversationId\)/);
  assert.match(historyLookup, /\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(historyLookup, /\.limit\(20\)/);
});

const pendingPath = fileURLToPath(new URL("../app/api/ai/pending/route.ts", import.meta.url));
const pendingSource = readFileSync(pendingPath, "utf8");

test("pending AI request lookup is scoped to the authenticated owner", () => {
  const pendingRequests = queryChain(pendingSource, "ai_requests");
  assert.match(pendingRequests, /^\.from\("ai_requests"\)/);
  assert.match(pendingRequests, /\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(pendingRequests, /\.in\("status", \[.*queued.*running.*\]\)/);
});

test("pending idempotency recovery is scoped to the authenticated owner and request", () => {
  const idempotencyLookup = queryChain(pendingSource, "ai_request_idempotency");
  assert.match(idempotencyLookup, /^\.from\("ai_request_idempotency"\)/);
  assert.match(idempotencyLookup, /\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(idempotencyLookup, /\.eq\("request_id", pending\.id\)/);
});

test("pending message recovery is scoped to the authenticated owner and conversation", () => {
  const pendingMessages = queryChain(pendingSource, "messages");
  assert.match(pendingMessages, /^\.from\("messages"\)/);
  assert.match(pendingMessages, /\.eq\("conversation_id", pending\.conversation_id\)/);
  assert.match(pendingMessages, /\.eq\("owner_id", auth\.user\.id\)/);
});

test("foreign conversation rejection precedes history, admin claims, and provider dispatch", () => {
  const accessCall = chatSource.indexOf("const conversationAccess = await lookupOwnedChatConversation(");
  const missingConversationGuard = chatSource.indexOf("if (!conversationAccess.authorized)", accessCall);
  const historyLookup = chatSource.indexOf('.from("messages")', missingConversationGuard);
  const adminClientCreation = chatSource.indexOf("const admin = createAdminClient()", missingConversationGuard);
  const claim = chatSource.indexOf('admin.rpc("claim_ai_request"', missingConversationGuard);
  const providerDispatch = chatSource.indexOf("await fetch(`${config.baseUrl}/chat/completions`", claim);

  assert.ok(accessCall >= 0, "route must invoke the tested ownership guard");
  assert.ok(missingConversationGuard > accessCall, "failed/foreign lookup must be rejected");
  assert.match(
    chatSource.slice(missingConversationGuard, historyLookup),
    /return\s+NextResponse\.json\([\s\S]*?status:\s*404/,
    "foreign and missing conversations must return the same non-enumerating 404 before history access",
  );
  assert.ok(historyLookup > missingConversationGuard, "message history must only be queried after the ownership rejection guard");
  assert.ok(adminClientCreation > historyLookup, "admin client must not be created before owner-scoped history access");
  assert.ok(claim > adminClientCreation, "billable request claim must follow ownership validation");
  assert.ok(providerDispatch > claim, "provider dispatch must follow the guarded request claim");
});


test("unauthenticated AI chat requests fail before runtime config, admin access, or provider dispatch", () => {
  const authLookup = chatSource.indexOf("const auth = await getAuthenticatedClient()");
  const unauthenticatedGuard = chatSource.indexOf("if (!auth)", authLookup);
  const runtimeConfig = chatSource.indexOf("const config = getAiRuntimeConfig()", unauthenticatedGuard);
  const adminClientCreation = chatSource.indexOf("const admin = createAdminClient()", unauthenticatedGuard);
  const providerDispatch = chatSource.indexOf("await fetch(`${config.baseUrl}/chat/completions`", unauthenticatedGuard);

  assert.ok(authLookup >= 0, "AI route must resolve authentication");
  assert.ok(unauthenticatedGuard > authLookup, "authentication must be checked immediately after resolution");
  assert.match(
    chatSource.slice(unauthenticatedGuard, runtimeConfig),
    /status:\s*401/,
    "unauthenticated requests must be rejected with 401",
  );
  assert.ok(runtimeConfig > unauthenticatedGuard, "provider runtime configuration must not be read before authentication");
  assert.ok(adminClientCreation > unauthenticatedGuard, "admin client must not be created before authentication");
  assert.ok(providerDispatch > adminClientCreation, "provider dispatch must remain downstream of authenticated admin flow");
});
