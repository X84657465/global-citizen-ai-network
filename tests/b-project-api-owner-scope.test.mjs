import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const routePath = fileURLToPath(new URL("../app/api/projects/route.ts", import.meta.url));
const routeSource = readFileSync(routePath, "utf8");
const itemRoutePath = fileURLToPath(new URL("../app/api/projects/[id]/route.ts", import.meta.url));
const itemRouteSource = readFileSync(itemRoutePath, "utf8");

test("projects GET requires configured Supabase and an authenticated user", () => {
  assert.match(routeSource, /export async function GET\(request: NextRequest\)/);
  assert.match(routeSource, /if \(!process\.env\.NEXT_PUBLIC_SUPABASE_URL \|\| !process\.env\.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY\)[\s\S]*?status: 503/);
  assert.match(routeSource, /const auth = await getAuthenticatedClient\(\);\s*if \(!auth\) return NextResponse\.json\([\s\S]*?status: 401/);
});

test("projects GET reads only active projects unless includeArchived is explicitly requested", () => {
  assert.match(routeSource, /const includeArchived = request\.nextUrl\.searchParams\.get\("includeArchived"\) === "true"/);
  assert.match(routeSource, /\.from\("projects"\)[\s\S]*?\.select\("id,title,description,archived_at,created_at,updated_at"\)/);
  assert.match(routeSource, /if \(!includeArchived\) query = query\.is\("archived_at", null\)/);
  assert.match(routeSource, /\.limit\(100\)/);
});

test("projects POST derives owner_id from the authenticated user, never the request body", () => {
  assert.match(routeSource, /export async function POST\(request: NextRequest\)/);
  assert.match(routeSource, /const input = body as \{ title\?: unknown; description\?: unknown \}/);
  assert.match(routeSource, /\.insert\(\{ owner_id: auth\.user\.id, title, description \}\)/);
  assert.doesNotMatch(routeSource, /owner_id:\s*input\./);
});

test("projects POST bounds and validates JSON input before inserting", () => {
  assert.match(routeSource, /readJsonBody\(request, 32768\)/);
  assert.match(routeSource, /if \(!parsed\.ok\)/);
  assert.match(routeSource, /title\.length < 1 \|\| title\.length > 160/);
  assert.match(routeSource, /description\.length > 4000/);
  assert.match(routeSource, /status: 201/);
});


test("projects GET explicitly scopes the query to the authenticated owner", () => {
  assert.match(routeSource, /\.from\("projects"\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/);
});

test("projects POST rejects a supplied description with a non-string, non-null type", () => {
  assert.match(routeSource, /input\.description !== undefined && input\.description !== null && typeof input\.description !== "string"[\s\S]*?status: 400/);
});

test("project item PATCH and DELETE explicitly scope writes to the authenticated owner", () => {
  assert.match(itemRouteSource, /\.update\(updates\)[\s\S]*?\.eq\("id", id\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/);
  assert.match(itemRouteSource, /\.delete\(\)[\s\S]*?\.eq\("id", id\)[\s\S]*?\.eq\("owner_id", auth\.user\.id\)/);
});
