import type { Session, User } from '@supabase/supabase-js';
import { getSupabaseClient } from '../cloud/supabaseClient.ts';
import { getEnvConfig } from '../config/env.ts';
import type { AuthUser } from '../types/domain.ts';

const AUTH_STORAGE_KEY = 'panelflow.auth.user';

export const DEMO_USER: AuthUser = {
  id: 'demo-lead-dev',
  displayName: 'Lead Reader',
  email: 'reader@panelflow.local',
  provider: 'demo',
  avatarInitials: 'LR'
};

export interface SignInRequest {
  readonly displayName?: string;
  readonly email?: string;
}

function deriveInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? 'U').toUpperCase();
  return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
}

function readStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

function writeStoredUser(user: AuthUser | null): void {
  try {
    if (user) {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures in restricted browsing contexts.
  }
}

function mapSupabaseUser(input: {
  readonly user: User;
  readonly session: Session | null;
}): AuthUser {
  const meta = input.user.user_metadata as Record<string, string | undefined> | undefined;
  const displayName =
    meta?.full_name || meta?.name || input.user.email?.split('@')[0] || 'Google Reader';
  const email = input.user.email ?? 'google-user@panelflow.cloud';
  const rawProvider = input.user.app_metadata?.provider;
  const provider: AuthUser['provider'] =
    rawProvider === 'google' ? 'google' : 'oidc';

  return {
    id: input.user.id,
    displayName,
    email,
    provider,
    avatarInitials: deriveInitials(displayName),
    accessToken: input.session?.access_token
  };
}

/**
 * Builds a standalone OAuth2 URL only when Supabase is not configured and VITE_GOOGLE_CLIENT_ID is supplied.
 */
export function buildOAuthAuthorizeUrl(): string | null {
  const cfg = getEnvConfig();
  if (cfg.authProvider === 'demo' || !cfg.googleClientId) {
    return null;
  }

  const state = crypto.randomUUID();
  try {
    sessionStorage.setItem('panelflow.oauth.state', state);
  } catch {
    // Best-effort CSRF state persistence.
  }

  const params = new URLSearchParams({
    client_id: cfg.googleClientId,
    redirect_uri: cfg.oauthRedirectUri,
    response_type: 'token',
    scope: cfg.gmailScopes,
    include_granted_scopes: 'true',
    state
  });

  return `${cfg.oauthAuthorizeUrl}?${params.toString()}`;
}

/**
 * Hydrates active session from Supabase Auth (including OAuth callback URLs) or local demo state.
 */
export async function hydrateAuthSession(): Promise<AuthUser> {
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user) {
        const mapped = mapSupabaseUser({
          user: data.session.user,
          session: data.session
        });
        writeStoredUser(mapped);
        if (
          typeof window !== 'undefined' &&
          window.location.pathname === '/auth/callback'
        ) {
          window.history.replaceState(null, '', '/');
        }
        return mapped;
      }
    } catch {
      // Fall back safely when network is unavailable.
    }
  }

  return getActiveUser();
}

/**
 * Subscribes to Supabase auth state transitions using 1 callback parameter.
 */
export function subscribeAuthChanges(onUser: (user: AuthUser) => void): () => void {
  const supabase = getSupabaseClient();
  if (!supabase) return () => undefined;

  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    if (session?.user) {
      const mapped = mapSupabaseUser({ user: session.user, session });
      writeStoredUser(mapped);
      onUser(mapped);
    } else {
      writeStoredUser(null);
      onUser(DEMO_USER);
    }
  });

  return () => {
    data.subscription.unsubscribe();
  };
}

/**
 * Synchronous read of the current cached or demo user (0 parameters).
 */
export function getActiveUser(): AuthUser {
  return readStoredUser() ?? DEMO_USER;
}

/**
 * Signs in via Supabase Google OAuth when configured, standalone OAuth2 if client ID exists,
 * or updates the local demo profile session.
 */
export async function signInUser(request: SignInRequest = {}): Promise<AuthUser> {
  const cfg = getEnvConfig();
  const supabase = getSupabaseClient();

  if (supabase && cfg.authProvider === 'google') {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: cfg.oauthRedirectUri
      }
    });
    if (error) {
      throw new Error(error.message);
    }
    return getActiveUser();
  }

  const oauthUrl = buildOAuthAuthorizeUrl();
  if (oauthUrl && typeof window !== 'undefined') {
    window.location.assign(oauthUrl);
    return getActiveUser();
  }

  const name = request.displayName?.trim() || DEMO_USER.displayName;
  const email = request.email?.trim() || DEMO_USER.email;
  const user: AuthUser = {
    id: `local-${Date.now()}`,
    displayName: name,
    email,
    provider: 'demo',
    avatarInitials: deriveInitials(name)
  };
  writeStoredUser(user);
  return user;
}

/**
 * Signs out of Supabase Auth (if active) and resets local session to guest mode (0 parameters).
 */
export async function signOutUser(): Promise<AuthUser> {
  const supabase = getSupabaseClient();
  if (supabase) {
    await supabase.auth.signOut().catch(() => undefined);
  }
  writeStoredUser(null);
  return DEMO_USER;
}
