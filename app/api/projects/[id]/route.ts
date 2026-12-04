import type { NextRequest } from "next/server";
import { readJsonBody } from "@/lib/http/read-json-body";
import { createProjectApiHandlers } from "@/lib/projects/project-api-handlers";
import { getAuthenticatedClient, isUuid } from "@/lib/supabase/authenticated";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

const handlers = createProjectApiHandlers({
  isConfigured: () =>
    Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY),
  getAuthenticatedClient,
  readJsonBody,
  isUuid,
});

export async function PATCH(request: NextRequest, context: RouteContext) {
  return handlers.PATCH(request, context);
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  return handlers.DELETE(request, context);
}
