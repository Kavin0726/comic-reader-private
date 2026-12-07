export interface EnvConfig {
  readonly authProvider: 'demo' | 'google' | 'oidc';
  readonly googleClientId: string;
  readonly gmailScopes: string;
  readonly oauthAuthorizeUrl: string;
  readonly oauthRedirectUri: string;
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly mlVisionEndpoint: string;
  readonly mlVoiceAnalyzeEndpoint: string;
  readonly mlTtsEndpoint: string;
  readonly formatConverterUrl: string;
}

function readEnvString(key: string): string {
  const env = import.meta.env as Record<string, string | undefined>;
  return (env[key] ?? '').trim();
}

/**
 * Returns normalized environment configuration using 0 parameters.
 * Reads Supabase, OAuth, and optional ML endpoints from `.env.local`.
 */
export function getEnvConfig(): EnvConfig {
  const rawProvider = readEnvString('VITE_AUTH_PROVIDER').toLowerCase();
  const authProvider =
    rawProvider === 'google' || rawProvider === 'oidc' ? rawProvider : 'demo';

  return {
    authProvider,
    googleClientId: readEnvString('VITE_GOOGLE_CLIENT_ID'),
    gmailScopes: readEnvString('VITE_GMAIL_SCOPES') || 'openid email profile',
    oauthAuthorizeUrl:
      readEnvString('VITE_OAUTH_AUTHORIZE_URL') ||
      'https://accounts.google.com/o/oauth2/v2/auth',
    oauthRedirectUri:
      readEnvString('VITE_OAUTH_REDIRECT_URI') ||
      (typeof window !== 'undefined'
        ? `${window.location.origin}/auth/callback`
        : 'http://localhost:5173/auth/callback'),
    supabaseUrl: readEnvString('VITE_SUPABASE_URL'),
    supabaseAnonKey: readEnvString('VITE_SUPABASE_ANON_KEY'),
    mlVisionEndpoint: readEnvString('VITE_ML_VISION_ENDPOINT'),
    mlVoiceAnalyzeEndpoint: readEnvString('VITE_ML_VOICE_ANALYZE_ENDPOINT'),
    mlTtsEndpoint: readEnvString('VITE_ML_TTS_ENDPOINT'),
    formatConverterUrl: readEnvString('VITE_FORMAT_CONVERTER_URL')
  };
}

/**
 * Reports whether Supabase URL and publishable/anon key are configured (0 parameters).
 */
export function isSupabaseConfigured(): boolean {
  const cfg = getEnvConfig();
  return Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey);
}
