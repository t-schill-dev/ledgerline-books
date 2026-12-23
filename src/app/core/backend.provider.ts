import { Provider } from '@angular/core';
import { environment } from '../../environments/environment';
import { BACKEND } from './backend';
import { isGuest } from './guest';
import { LocalBackend } from './local-backend';
import { SupabaseBackend } from './supabase-backend';

/**
 * Supabase when the build has its URL and key, otherwise demo mode in this browser.
 * A guest gets demo mode in this tab only, even on a Supabase build.
 */
export function provideBackend(): Provider {
  return {
    provide: BACKEND,
    useFactory: () =>
      isGuest()
        ? new LocalBackend(sessionStorage)
        : environment.supabaseUrl && environment.supabaseAnonKey
          ? new SupabaseBackend(
              environment.supabaseUrl,
              environment.supabaseAnonKey,
              undefined,
              environment.supabaseSchema,
            )
          : new LocalBackend(),
  };
}
