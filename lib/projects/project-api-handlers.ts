type QueryResult = { data: unknown; error: unknown };

interface ProjectQuery extends PromiseLike<QueryResult> {
  select(columns: string): ProjectQuery;
  eq(column: string, value: string): ProjectQuery;
  order(column: string, options: { ascending: boolean }): ProjectQuery;
  limit(count: number): ProjectQuery;
  is(column: string, value: null): ProjectQuery;
  insert(values: Record<string, unknown>): ProjectQuery;
  update(values: Record<string, unknown>): ProjectQuery;
  delete(): ProjectQuery;
  single(): Promise<QueryResult>;
  maybeSingle(): Promise<QueryResult>;
}

interface ProjectSupabase {
  from(table: string): ProjectQuery;
}

type AuthenticatedClient = {
  supabase: unknown;
  user: { id: string };
};

type JsonBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 };

type ProjectApiDependencies = {
  isConfigured: () => boolean;
  getAuthenticatedClient: () => Promise<AuthenticatedClient | null>;
  readJsonBody: (request: Request, maxBytes: number) => Promise<JsonBodyResult>;
  isUuid: (value: string) => boolean;
  now?: () => string;
};

type RouteContext = { params: Promise<{ id: string }> };

const PROJECT_COLUMNS = "id,title,description,archived_at,created_at,updated_at";
const MAX_BODY_BYTES = 32768;

function json(body: unknown, status = 200, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

function unavailable() {
  return json({ error: "資料庫尚未設定。" }, 503);
}

function unauthenticated() {
  return json({ error: "請先登入。" }, 401);
}

function invalidBody(status: 400 | 413) {
  const message = status === 413 ? "請求內容超過大小限制。" : "請提供有效的專案資料。";
  return json({ error: message }, status);
}

export function createProjectApiHandlers(deps: ProjectApiDependencies) {
  async function GET(request: Request) {
    if (!deps.isConfigured()) return unavailable();
    const auth = await deps.getAuthenticatedClient();
    if (!auth) return unauthenticated();

    const includeArchived = new URL(request.url).searchParams.get("includeArchived") === "true";
    let query = (auth.supabase as ProjectSupabase)
      .from("projects")
      .select(PROJECT_COLUMNS)
      .eq("owner_id", auth.user.id)
      .order("updated_at", { ascending: false })
      .limit(100);
    if (!includeArchived) query = query.is("archived_at", null);

    const { data, error } = await query;
    if (error) return json({ error: "目前無法讀取專案。" }, 500);
    return json({ projects: data }, 200, { "Cache-Control": "no-store" });
  }

  async function POST(request: Request) {
    if (!deps.isConfigured()) return unavailable();
    const auth = await deps.getAuthenticatedClient();
    if (!auth) return unauthenticated();

    const parsed = await deps.readJsonBody(request, MAX_BODY_BYTES);
    if (!parsed.ok) return invalidBody(parsed.status);

    const body = parsed.value;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "請提供有效的專案資料。" }, 400);
    }

    const input = body as { title?: unknown; description?: unknown };
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (
      input.description !== undefined &&
      input.description !== null &&
      typeof input.description !== "string"
    ) {
      return json({ error: "專案說明格式不正確。" }, 400);
    }
    const description = typeof input.description === "string" ? input.description.trim() : null;
    if (title.length < 1 || title.length > 160 || (description !== null && description.length > 4000)) {
      return json({ error: "專案名稱或說明長度不符合限制。" }, 400);
    }

    const { data, error } = await (auth.supabase as ProjectSupabase)
      .from("projects")
      .insert({ owner_id: auth.user.id, title, description })
      .select("id,title,description,created_at,updated_at")
      .single();

    if (error) return json({ error: "目前無法建立專案。" }, 500);
    return json({ project: data }, 201, { "Cache-Control": "no-store" });
  }

  async function PATCH(request: Request, context: RouteContext) {
    if (!deps.isConfigured()) return unavailable();
    const { id } = await context.params;
    if (!deps.isUuid(id)) return json({ error: "專案識別碼格式錯誤。" }, 400);
    const auth = await deps.getAuthenticatedClient();
    if (!auth) return unauthenticated();

    const parsed = await deps.readJsonBody(request, MAX_BODY_BYTES);
    if (!parsed.ok) return invalidBody(parsed.status);
    const body = parsed.value;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "請提供有效的專案資料。" }, 400);
    }

    const input = body as { title?: unknown; description?: unknown; archived?: unknown };
    const updates: { title?: string; description?: string | null; archived_at?: string | null } = {};
    if (input.title !== undefined) {
      if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.trim().length > 160) {
        return json({ error: "專案名稱長度不符合限制。" }, 400);
      }
      updates.title = input.title.trim();
    }
    if (input.archived !== undefined) {
      if (typeof input.archived !== "boolean") {
        return json({ error: "封存狀態必須是布林值。" }, 400);
      }
      updates.archived_at = input.archived ? (deps.now ?? (() => new Date().toISOString()))() : null;
    }
    if (input.description !== undefined) {
      if (input.description !== null && (typeof input.description !== "string" || input.description.length > 4000)) {
        return json({ error: "專案說明長度不符合限制。" }, 400);
      }
      updates.description = typeof input.description === "string" ? input.description.trim() : null;
    }
    if (Object.keys(updates).length === 0) {
      return json({ error: "沒有可更新的欄位。" }, 400);
    }

    const { data, error } = await (auth.supabase as ProjectSupabase)
      .from("projects")
      .update(updates)
      .eq("id", id)
      .eq("owner_id", auth.user.id)
      .select(PROJECT_COLUMNS)
      .maybeSingle();

    if (error) return json({ error: "目前無法更新專案。" }, 500);
    if (!data) return json({ error: "找不到專案。" }, 404);
    return json({ project: data }, 200, { "Cache-Control": "no-store" });
  }

  async function DELETE(_request: Request, context: RouteContext) {
    if (!deps.isConfigured()) return unavailable();
    const { id } = await context.params;
    if (!deps.isUuid(id)) return json({ error: "專案識別碼格式錯誤。" }, 400);
    const auth = await deps.getAuthenticatedClient();
    if (!auth) return unauthenticated();

    const { data, error } = await (auth.supabase as ProjectSupabase)
      .from("projects")
      .delete()
      .eq("id", id)
      .eq("owner_id", auth.user.id)
      .select("id")
      .maybeSingle();

    if (error) return json({ error: "目前無法刪除專案。" }, 500);
    if (!data) return json({ error: "找不到專案。" }, 404);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }

  return { GET, POST, PATCH, DELETE };
}
