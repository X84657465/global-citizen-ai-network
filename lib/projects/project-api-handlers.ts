type ProjectQueryResult = { data: unknown; error: unknown };

type ProjectQuery = PromiseLike<ProjectQueryResult> & {
  select: (columns: string) => ProjectQuery;
  eq: (column: string, value: string) => ProjectQuery;
  order: (column: string, options: { ascending: boolean }) => ProjectQuery;
  limit: (count: number) => ProjectQuery;
  is: (column: string, value: null) => ProjectQuery;
  insert: (values: Record<string, unknown>) => ProjectQuery;
  update: (values: Record<string, unknown>) => ProjectQuery;
  delete: () => ProjectQuery;
  maybeSingle: () => Promise<ProjectQueryResult>;
  single: () => Promise<ProjectQueryResult>;
};

type ProjectAuth = {
  supabase: {
    from: (table: "projects") => ProjectQuery;
  };
  user: { id: string };
};

type ProjectApiDependencies = {
  isConfigured: () => boolean;
  getAuthenticatedClient: () => Promise<ProjectAuth | null>;
  readJsonBody: (request: Request, maxBytes: number) => Promise<
    | { ok: true; value: unknown }
    | { ok: false; status: 400 | 413 }
  >;
  isUuid: (value: string) => boolean;
  now?: () => string;
};

type RouteContext = { params: Promise<{ id: string }> };

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const unavailable = () => json({ error: "資料庫尚未設定。" }, 503);
const unauthorized = () => json({ error: "請先登入。" }, 401);
const invalidBody = () => json({ error: "請提供有效的專案資料。" }, 400);

async function parseBody(
  request: Request,
  readJsonBody: ProjectApiDependencies["readJsonBody"],
) {
  const parsed = await readJsonBody(request, 32768);
  if (!parsed.ok) {
    const message = parsed.status === 413
      ? "請求內容超過大小限制。"
      : "請提供有效的專案資料。";
    return { response: json({ error: message }, parsed.status) } as const;
  }
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    return { response: invalidBody() } as const;
  }
  return { value: parsed.value as Record<string, unknown> } as const;
}

export function createProjectApiHandlers(deps: ProjectApiDependencies) {
  const now = deps.now ?? (() => new Date().toISOString());

  async function authenticate() {
    if (!deps.isConfigured()) return { response: unavailable() } as const;
    const auth = await deps.getAuthenticatedClient();
    if (!auth) return { response: unauthorized() } as const;
    return { auth } as const;
  }

  async function GET(request: Request) {
    const result = await authenticate();
    if ("response" in result) return result.response;

    const url = new URL(request.url);
    const includeArchived = url.searchParams.get("includeArchived") === "true";
    let query = result.auth.supabase
      .from("projects")
      .select("id,title,description,archived_at,created_at,updated_at")
      .eq("owner_id", result.auth.user.id)
      .order("updated_at", { ascending: false })
      .limit(100);
    if (!includeArchived) query = query.is("archived_at", null);

    const { data, error } = await query;
    if (error) return json({ error: "目前無法讀取專案。" }, 500);
    return json({ projects: data });
  }

  async function POST(request: Request) {
    const result = await authenticate();
    if ("response" in result) return result.response;

    const parsed = await parseBody(request, deps.readJsonBody);
    if ("response" in parsed) return parsed.response;
    const title = typeof parsed.value.title === "string" ? parsed.value.title.trim() : "";
    const rawDescription = parsed.value.description;
    if (rawDescription !== undefined && rawDescription !== null && typeof rawDescription !== "string") {
      return json({ error: "專案名稱或說明長度不符合限制。" }, 400);
    }
    const description = typeof rawDescription === "string" ? rawDescription.trim() : null;
    if (title.length < 1 || title.length > 160 || (description !== null && description.length > 4000)) {
      return json({ error: "專案名稱或說明長度不符合限制。" }, 400);
    }

    const { data, error } = await result.auth.supabase
      .from("projects")
      .insert({ owner_id: result.auth.user.id, title, description })
      .select("id,title,description,created_at,updated_at")
      .single();
    if (error) return json({ error: "目前無法建立專案。" }, 400);
    return json({ project: data }, 201);
  }

  async function PATCH(request: Request, context: RouteContext) {
    const { id } = await context.params;
    if (!deps.isUuid(id)) return json({ error: "專案識別碼格式錯誤。" }, 400);
    const result = await authenticate();
    if ("response" in result) return result.response;

    const parsed = await parseBody(request, deps.readJsonBody);
    if ("response" in parsed) return parsed.response;
    const input = parsed.value;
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
      updates.archived_at = input.archived ? now() : null;
    }
    if (input.description !== undefined) {
      if (input.description !== null && (typeof input.description !== "string" || input.description.length > 4000)) {
        return json({ error: "專案說明長度不符合限制。" }, 400);
      }
      updates.description = typeof input.description === "string" ? input.description.trim() : null;
    }
    if (Object.keys(updates).length === 0) return json({ error: "沒有可更新的欄位。" }, 400);

    const { data, error } = await result.auth.supabase
      .from("projects")
      .update(updates)
      .eq("id", id)
      .eq("owner_id", result.auth.user.id)
      .select("id,title,description,archived_at,created_at,updated_at")
      .maybeSingle();
    if (error) return json({ error: "目前無法更新專案。" }, 400);
    if (!data) return json({ error: "找不到專案。" }, 404);
    return json({ project: data });
  }

  async function DELETE(_request: Request, context: RouteContext) {
    void _request;
    const { id } = await context.params;
    if (!deps.isUuid(id)) return json({ error: "專案識別碼格式錯誤。" }, 400);
    const result = await authenticate();
    if ("response" in result) return result.response;

    const { data, error } = await result.auth.supabase
      .from("projects")
      .delete()
      .eq("id", id)
      .eq("owner_id", result.auth.user.id)
      .select("id")
      .maybeSingle();
    if (error) return json({ error: "目前無法刪除專案。" }, 400);
    if (!data) return json({ error: "找不到專案。" }, 404);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }

  return { GET, POST, PATCH, DELETE };
}
