import { createClient } from '@supabase/supabase-js';
import { getEnvConfig, isSupabaseConfigured } from '../config/env.js';

export function createUserSupabaseClient(accessToken, env = getEnvConfig()) {
  if (!isSupabaseConfigured(env)) {
    return null;
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    }
  });
}

export function createAnonSupabaseClient(env = getEnvConfig()) {
  if (!isSupabaseConfigured(env)) {
    return null;
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

export function createAdminSupabaseClient(env = getEnvConfig()) {
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    return null;
  }
  return createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}
