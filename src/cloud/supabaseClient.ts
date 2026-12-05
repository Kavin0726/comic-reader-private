import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getEnvConfig } from '../config/env.ts';

let cachedClient: SupabaseClient | null | undefined;

/**
 * Returns the shared Supabase browser client using 0 parameters,
 * or `null` when `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` are not configured.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (cachedClient !== undefined) {
    return cachedClient;
  }

  const cfg = getEnvConfig();
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    cachedClient = null;
    return cachedClient;
  }

  cachedClient = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });
  return cachedClient;
}

/**
 * Clears cached client reference (used in unit tests).
 */
export function resetSupabaseClientCache(): void {
  cachedClient = undefined;
}
