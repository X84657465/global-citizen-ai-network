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
  isUuid: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
});

export const GET = handlers.GET;
export const POST = handlers.POST;
