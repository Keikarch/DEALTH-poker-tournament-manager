import { createClient } from "https://esm.sh/@supabase/supabase-js@2.121.0";

const ALLOWED_ORIGINS = new Set(["https://dealth.mokusei.date"]);

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const corsHeaders = buildCorsHeaders(origin);
  try {
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse(403, { error: "Origin not allowed" }, corsHeaders);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (request.method !== "POST") {
      return jsonResponse(405, { error: "Method not allowed" }, corsHeaders);
    }

    const authHeader = request.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse(401, { error: "Unauthorized" }, corsHeaders);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return jsonResponse(500, { error: "Server configuration missing" }, corsHeaders);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userError } = await userClient.auth
      .getUser();
    if (userError || !userData.user) {
      return jsonResponse(401, { error: "Unauthorized" }, corsHeaders);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { error: deleteUserError } = await adminClient.auth.admin.deleteUser(
      userData.user.id,
    );
    if (deleteUserError) {
      console.error(
        "[DEALTH account deletion] Auth user deletion failed",
        deleteUserError,
      );
      return jsonResponse(500, { error: "Account deletion failed" }, corsHeaders);
    }

    return jsonResponse(200, { deleted: true }, corsHeaders);
  } catch (error) {
    console.error("[DEALTH account deletion] Request failed", error);
    return jsonResponse(500, {
      error: "Account deletion could not be completed",
    }, corsHeaders);
  }
});
