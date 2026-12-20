import 'dotenv/config';

export function getEnvConfig() {
  return {
    port: Number(process.env.PORT || 4000),
    nodeEnv: process.env.NODE_ENV || 'development',
    corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    publicAppUrl: process.env.PUBLIC_APP_URL || 'http://localhost:5173',
    maxUploadSizeMb: Number(process.env.MAX_UPLOAD_SIZE_MB || 10),
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    adminUserIds: (process.env.ADMIN_USER_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  };
}

export function isSupabaseConfigured(env = getEnvConfig()) {
  return Boolean(env.supabaseUrl && env.supabaseAnonKey);
}

/**
 * Converts a finite rupee amount to integer paise without floating-point drift.
 */
export function rupeesToPaise(rupees) {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  const num = Number(rupees);
  if (!Number.isFinite(num)) {
    throw new Error('Invalid monetary amount');
  }
  return Math.round((num + Math.sign(num) * 1e-12) * 100);
}

/**
 * Converts integer paise back to exact 2-decimal rupees.
 */
export function paiseToRupees(paise) {
  if (paise === null || paise === undefined) return 0;
  return Number(paise) / 100;
}
