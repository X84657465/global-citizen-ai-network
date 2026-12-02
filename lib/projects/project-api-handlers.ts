export type ProjectApiDependencies = {
  isConfigured: () => boolean;
  getAuthenticatedClient: () => Promise<{ supabase: any; user: { id: string } } | null>;
  readJsonBody: (request: Request, maxBytes: number) => Promise<
    | { ok: true; value: unknown }
    | { ok: false; status: 400 | 413 }
  >;
  isUuid: (value: string) => boolean;
  now?: () => string;
};

type RouteContext = { params: Promise<{ id: string }> };

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function configurationError() {
  return json({ error: "資料庫尚未設定。" }, 503);
}

function authenticationError() {
  return json({ error: "請先登入。" }, 401);
}

function invalidBodyError(status: 400 | 413) {
  return json({
    error: status === 413 ? "請求內容超過大小限制。" : "請提供有效的專案資料。",
  }, status);
}

export function createProjectApiHandlers(deps: ProjectApiDependencies) {
  const now = deps.now ?? (() => new Date().toISOString());

  async function authenticate() {
    if (!deps.isConfigured()) return { response: configurationError() } as const;
    const auth = await deps.getAuthenticatedClient();
    if (!auth) return { response: authenticationError() } as const;
    return { auth } as const;
  }

  async function parseObject(request: Request) {
    const parsed = await deps.readJsonBody(request, 32768);
    if (!parsed.ok) return { response: invalidBodyError(parsed.status) } as const;
    if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
      return { response: json({ error: "請提供有效的專案資料。" }, 400) } as const;
    }
    return { body: parsed.value as Record<string, unknown> } as const;
  }

  async function GET(request: Request) {
    const result = await authenticate();
    if ("response" in result) return result.response;

    const includeArchived = new URL(request.url).searchParams.get("includeArchived") === "true";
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

    const parsed = await parseObject(request);
    if ("response" in parsed) return parsed.response;

    const title = typeof parsed.body.title === "string" ? parsed.body.title.trim() : "";
    const description = typeof parsed.body.description === "string" ? parsed.body.description.trim() : null;
    if (title.length < 1 || title.length > 160 || (description && description.length > 4000)) {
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
    const result = await authenticate();
    if ("response" in result) return result.response;

    const { id } = await context.params;
    if (!deps.isUuid(id)) return json({ error: "專案識別碼格式錯誤。" }, 400);

    const parsed = await parseObject(request);
    if ("response" in parsed) return parsed.response;

    const input = parsed.body;
    const updates: { title?: string; description?: string | null; archived_at?: string | null } = {};
    if (input.title !== undefined) {
      if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.trim().length > 160) {
        return json({ error: "專案名稱長度不符合限制。" }, 400);
      }
      updates.title = input.title.trim();
    }
    if (input.archived !== undefined) {
      if (typeof input.archived !== "boolean") return json({ error: "封存狀態必須是布林值。" }, 400);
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
    const result = await authenticate();
    if ("response" in result) return result.response;

    const { id } = await context.params;
    if (!deps.isUuid(id)) return json({ error: "專案識別碼格式錯誤。" }, 400);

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
