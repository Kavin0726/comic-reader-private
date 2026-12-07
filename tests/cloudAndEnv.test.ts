// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSupabaseClient, resetSupabaseClientCache } from '../src/cloud/supabaseClient.ts';
import { getEnvConfig, isSupabaseConfigured } from '../src/config/env.ts';
import { LibraryStore } from '../src/library/libraryStore.ts';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    }
  };
}

describe('Cloud Env Config, Supabase Client & Library Store', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetSupabaseClientCache();
  });

  it('reads Supabase and Google OAuth configuration from Vite env', () => {
    vi.stubEnv('VITE_AUTH_PROVIDER', 'google');
    vi.stubEnv('VITE_OAUTH_REDIRECT_URI', 'http://localhost:5173/auth/callback');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_test_key');

    const cfg = getEnvConfig();
    expect(cfg.authProvider).toBe('google');
    expect(cfg.oauthRedirectUri).toBe('http://localhost:5173/auth/callback');
    expect(cfg.supabaseUrl).toBe('https://example.supabase.co');
    expect(cfg.supabaseAnonKey).toBe('sb_publishable_test_key');
    expect(isSupabaseConfigured()).toBe(true);
    expect(getSupabaseClient()).not.toBeNull();
  });

  it('returns null Supabase client when credentials are unset', () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');

    expect(isSupabaseConfigured()).toBe(false);
    expect(getSupabaseClient()).toBeNull();
  });

  it('persists source links and clamped settings offline', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');

    const store = new LibraryStore();
    const link = await store.addSourceLink({
      label: 'Official Issue',
      sourceUrl: 'https://example.com/comic'
    });
    expect(store.getSourceLinks()).toHaveLength(1);
    expect(store.getSourceLinks()[0]?.id).toBe(link.id);

    await store.deleteSourceLink(link.id);
    expect(store.getSourceLinks()).toHaveLength(0);

    const updated = store.updateSettings({ wordDelayMs: 99 });
    expect(updated.wordDelayMs).toBe(50);
  });
});
