const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY;

export function isSupabaseConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

export async function checkSupabaseHealth() {
  if (!isSupabaseConfigured()) {
    return { ok: false, engine: "alasql", label: "AlaSQL (Browser)" };
  }

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/`, {
      method: "GET",
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
      },
    });
    if (res.ok || res.status === 401 || res.status === 404) {
      return {
        ok: true,
        engine: "supabase",
        label: "Supabase (drawdb-app)",
        url: SUPABASE_URL,
      };
    }
    return { ok: false, engine: "alasql", label: "AlaSQL (Browser)" };
  } catch {
    return { ok: false, engine: "alasql", label: "AlaSQL (Browser)" };
  }
}

export { SUPABASE_URL };
