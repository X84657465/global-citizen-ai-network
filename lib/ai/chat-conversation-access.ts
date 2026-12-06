import type { SupabaseClient } from "@supabase/supabase-js";

export type OwnedChatConversation = {
  id: string;
  project_id: string | null;
};

// Use the client library’s native builder typing rather than structurally
// expanding its generic query builder against a mock filter interface.
export type ConversationLookupClient = Pick<SupabaseClient, "from">;

export type OwnedConversationResult =
  | { authorized: true; conversation: OwnedChatConversation }
  | { authorized: false; conversation: null };

/**
 * Resolve a conversation only inside the authenticated member's ownership
 * scope. Lookup errors and missing/foreign rows intentionally share one
 * denial result so callers cannot enumerate another member's conversations.
 */
export async function lookupOwnedChatConversation(
  client: ConversationLookupClient,
  ownerId: string,
  conversationId: string,
): Promise<OwnedConversationResult> {
  const { data, error } = await client
    .from("conversations")
    .select("id,project_id")
    .eq("id", conversationId)
    .eq("owner_id", ownerId)
    .maybeSingle();

  if (error || !data) return { authorized: false, conversation: null };
  return { authorized: true, conversation: data };
}
