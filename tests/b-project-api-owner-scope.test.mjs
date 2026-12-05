import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createProjectApiHandlers } from "../lib/projects/project-api-handlers.ts";
import { readJsonBody } from "../lib/http/read-json-body.ts";

const MEMBER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";

const routePath = new URL("../app/api/projects/route.ts", import.meta.url);
const routeSource = readFileSync(routePath, "utf8");
const itemRoutePath = new URL("../app/api/projects/[id]/route.ts", import.meta.url);
const itemRouteSource = readFileSync(itemRoutePath, "utf8");

function makeHarness({ userId = MEMBER_A, authenticated = true, configured = true, queryError = null } = {}) {
  const rows = [
    { id: PROJECT_A, owner_id: MEMBER_A, title: "A active", description: null, archived_at: null, created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" },
    { id: PROJECT_B, owner_id: MEMBER_B, title: "B private", description: null, archived_at: null, created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" },
    { id: "33333333-3333-4333-8333-333333333333", owner_id: MEMBER_A, title: "A archived", description: null, archived_at: "2026-12-01T12:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T12:00:00.000Z" },
  ];
  const queries = [];

  class FakeQuery {
    constructor() {
      this.mode = "select";
      this.filters = [];
      this.values = null;
      this.orderBy = null;
      this.limitValue = null;
      queries.push(this);
    }

    select(columns) { this.columns = columns; return this; }
    project(row) {
      if (!this.columns || this.columns === "*") return { ...row };
      return Object.fromEntries(this.columns.split(",").map((column) => [column.trim(), row[column.trim()]]));
    }
    eq(column, value) { this.filters.push((row) => row[column] === value); return this; }
    is(column, value) { this.filters.push((row) => row[column] === value); return this; }
    order(column, options) { this.orderBy = { column, ...options }; return this; }
    limit(count) { this.limitValue = count; return this; }
    insert(values) { this.mode = "insert"; this.values = values; return this; }
    update(values) { this.mode = "update"; this.values = values; return this; }
    delete() { this.mode = "delete"; return this; }

    async execute() {
      if (queryError) return { data: null, error: queryError };
      if (this.mode === "insert") {
        const row = {
          id: "44444444-4444-4444-8444-444444444444",
          created_at: "2026-12-02T00:00:00.000Z",
          updated_at: "2026-12-02T00:00:00.000Z",
          ...this.values,
        };
        rows.push(row);
        return { data: this.project(row), error: null };
      }

      const matching = rows.filter((row) => this.filters.every((filter) => filter(row)));
      if (this.mode === "select") {
        const selected = [...matching];
        if (this.orderBy) {
          selected.sort((left, right) => {
            const comparison = String(left[this.orderBy.column]).localeCompare(String(right[this.orderBy.column]));
            return this.orderBy.ascending ? comparison : -comparison;
          });
        }
        return { data: selected.slice(0, this.limitValue ?? selected.length).map((row) => this.project(row)), error: null };
      }
      if (matching.length === 0) return { data: null, error: null };
      const target = matching[0];
      if (this.mode === "update") {
        Object.assign(target, this.values);
        return { data: this.project(target), error: null };
      }
      const index = rows.indexOf(target);
      rows.splice(index, 1);
      return { data: { id: target.id }, error: null };
    }

    then(resolve, reject) { return this.execute().then(resolve, reject); }
    single() { return this.execute(); }
    maybeSingle() { return this.execute(); }
  }

  const supabase = { from(table) { assert.equal(table, "projects"); return new FakeQuery(); } };
  const handlers = createProjectApiHandlers({
    isConfigured: () => configured,
    getAuthenticatedClient: async () => authenticated ? { supabase, user: { id: userId } } : null,
    readJsonBody,
    isUuid: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    now: () => "2026-12-02T01:02:03.000Z",
  });
  return { handlers, rows, queries };
}

function jsonRequest(url, value, method = "POST") {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
}

test("GET returns only the authenticated owner's active projects by default", async () => {
  const { handlers } = makeHarness();
  const response = await handlers.GET(new Request("http://localhost/api/projects"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.projects.map((project) => project.id), [PROJECT_A]);
});

test("GET includeArchived=true still scopes archived and active rows to the authenticated owner", async () => {
  const { handlers } = makeHarness();
  const response = await handlers.GET(new Request("http://localhost/api/projects?includeArchived=true"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(new Set(body.projects.map((project) => project.id)), new Set([
    PROJECT_A,
    "33333333-3333-4333-8333-333333333333",
  ]));
});

test("POST ignores a forged client owner_id and stamps the authenticated owner", async () => {
  const { handlers, rows } = makeHarness();
  const response = await handlers.POST(jsonRequest("http://localhost/api/projects", {
    owner_id: MEMBER_B,
    title: "Created by A",
    description: "Owner must come from auth.",
  }));
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal("owner_id" in body.project, false);
  assert.equal(rows.find((row) => row.title === "Created by A").owner_id, MEMBER_A);
});

test("PATCH updates an owned project but cannot change a foreign-owned project", async () => {
  const { handlers, rows } = makeHarness();
  const ownResponse = await handlers.PATCH(
    jsonRequest("http://localhost/api/projects/" + PROJECT_A, { title: "A updated" }, "PATCH"),
    { params: Promise.resolve({ id: PROJECT_A }) },
  );
  assert.equal(ownResponse.status, 200);
  assert.equal(rows.find((row) => row.id === PROJECT_A).title, "A updated");

  const foreignResponse = await handlers.PATCH(
    jsonRequest("http://localhost/api/projects/" + PROJECT_B, { title: "tampered by A" }, "PATCH"),
    { params: Promise.resolve({ id: PROJECT_B }) },
  );
  assert.equal(foreignResponse.status, 404);
  assert.equal(rows.find((row) => row.id === PROJECT_B).title, "B private");
});

test("DELETE removes an owned project but leaves a foreign-owned project untouched", async () => {
  const { handlers, rows } = makeHarness();
  const ownResponse = await handlers.DELETE(
    new Request("http://localhost/api/projects/" + PROJECT_A, { method: "DELETE" }),
    { params: Promise.resolve({ id: PROJECT_A }) },
  );
  assert.equal(ownResponse.status, 204);
  assert.equal(rows.some((row) => row.id === PROJECT_A), false);

  const foreignResponse = await handlers.DELETE(
    new Request("http://localhost/api/projects/" + PROJECT_B, { method: "DELETE" }),
    { params: Promise.resolve({ id: PROJECT_B }) },
  );
  assert.equal(foreignResponse.status, 404);
  assert.equal(rows.find((row) => row.id === PROJECT_B).owner_id, MEMBER_B);
});

test("POST and PATCH reject bodies above the shared 32 KiB limit without mutating projects", async () => {
  const { handlers, rows } = makeHarness();
  const originalCount = rows.length;
  const oversized = { title: "Oversized", description: "x".repeat(32768) };

  const postResponse = await handlers.POST(jsonRequest("http://localhost/api/projects", oversized));
  assert.equal(postResponse.status, 413);
  assert.equal(rows.length, originalCount);

  const patchResponse = await handlers.PATCH(
    jsonRequest("http://localhost/api/projects/" + PROJECT_A, oversized, "PATCH"),
    { params: Promise.resolve({ id: PROJECT_A }) },
  );
  assert.equal(patchResponse.status, 413);
  assert.equal(rows.find((row) => row.id === PROJECT_A).title, "A active");
});

test("project handlers fail closed when database configuration or authentication is missing", async () => {
  const unconfigured = makeHarness({ configured: false });
  assert.equal((await unconfigured.handlers.GET(new Request("http://localhost/api/projects"))).status, 503);

  const anonymous = makeHarness({ authenticated: false });
  assert.equal((await anonymous.handlers.GET(new Request("http://localhost/api/projects"))).status, 401);
});


test("database query failures return generic errors without leaking backend details", async () => {
  const backendFailure = { message: "private database host and query details" };
  const failed = makeHarness({ queryError: backendFailure });

  const getResponse = await failed.handlers.GET(new Request("http://localhost/api/projects"));
  assert.equal(getResponse.status, 500);
  assert.deepEqual(await getResponse.clone().json(), { error: "目前無法讀取專案。" });

  const postResponse = await failed.handlers.POST(jsonRequest("http://localhost/api/projects", {
    title: "database failure",
  }));
  assert.equal(postResponse.status, 500);
  assert.deepEqual(await postResponse.clone().json(), { error: "目前無法建立專案。" });

  const patchResponse = await failed.handlers.PATCH(
    jsonRequest("http://localhost/api/projects/" + PROJECT_A, { title: "must not persist" }, "PATCH"),
    { params: Promise.resolve({ id: PROJECT_A }) },
  );
  assert.equal(patchResponse.status, 500);
  assert.deepEqual(await patchResponse.clone().json(), { error: "目前無法更新專案。" });

  const deleteResponse = await failed.handlers.DELETE(
    new Request("http://localhost/api/projects/" + PROJECT_A, { method: "DELETE" }),
    { params: Promise.resolve({ id: PROJECT_A }) },
  );
  assert.equal(deleteResponse.status, 500);
  assert.deepEqual(await deleteResponse.clone().json(), { error: "目前無法刪除專案。" });

  for (const response of [getResponse, postResponse, patchResponse, deleteResponse]) {
    assert.equal((await response.clone().text()).includes("private database host"), false);
  }
});

test("POST rejects non-string descriptions and descriptions over 4000 characters", async () => {
  for (const description of [42, true, {}, ["not", "a", "string"], "x".repeat(4001)]) {
    const { handlers, rows } = makeHarness();
    const originalCount = rows.length;
    const response = await handlers.POST(jsonRequest("http://localhost/api/projects", {
      title: "Invalid description",
      description,
    }));
    assert.equal(response.status, 400);
    assert.equal(rows.length, originalCount);
  }

  const { handlers, rows } = makeHarness();
  const response = await handlers.POST(jsonRequest("http://localhost/api/projects", {
    title: "Explicitly empty description",
    description: null,
  }));
  assert.equal(response.status, 201);
  assert.equal(rows.find((row) => row.title === "Explicitly empty description").description, null);
});

test("PATCH rejects non-string descriptions without mutating the project", async () => {
  for (const description of [{ invalid: true }, 42, false]) {
    const { handlers, rows } = makeHarness();
    const originalDescription = rows.find((row) => row.id === PROJECT_A).description;
    const response = await handlers.PATCH(
      jsonRequest("http://localhost/api/projects/" + PROJECT_A, { description }, "PATCH"),
      { params: Promise.resolve({ id: PROJECT_A }) },
    );
    assert.equal(response.status, 400);
    assert.equal(rows.find((row) => row.id === PROJECT_A).description, originalDescription);
  }
});


test("project routes stay dynamic and delegate to the owner-scoped handlers", () => {
  for (const source of [routeSource, itemRouteSource]) {
    assert.match(source, /export const dynamic = "force-dynamic"/);
    assert.match(source, /createProjectApiHandlers\(\{/);
  }
  assert.match(routeSource, /return handlers\.GET\(request\)/);
  assert.match(routeSource, /return handlers\.POST\(request\)/);
  assert.match(itemRouteSource, /return handlers\.PATCH\(request, context\)/);
  assert.match(itemRouteSource, /return handlers\.DELETE\(request, context\)/);
});
