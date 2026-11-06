import { Provider } from '@angular/core';
import { environment } from '../../environments/environment';
import { BACKEND } from './backend';
import { LocalBackend } from './local-backend';
import { SupabaseBackend } from './supabase-backend';

/** Supabase when the build has its URL and key, otherwise demo mode in this browser. */
export function provideBackend(): Provider {
  return {
    provide: BACKEND,
    useFactory: () =>
      environment.supabaseUrl && environment.supabaseAnonKey
        ? new SupabaseBackend(environment.supabaseUrl, environment.supabaseAnonKey)
        : new LocalBackend(),
  };
}
