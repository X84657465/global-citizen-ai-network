import { createProjectApiHandlers } from "@/lib/projects/project-api-handlers";
import { readJsonBody } from "@/lib/http/read-json-body";
import { getAuthenticatedClient } from "@/lib/supabase/authenticated";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createProjectApiHandlers({
  isConfigured: () => Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  ),
  getAuthenticatedClient,
  readJsonBody,
  isUuid: () => false,
});

export const GET = handlers.GET;
export const POST = handlers.POST;
