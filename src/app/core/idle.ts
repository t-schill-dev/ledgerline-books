import { DestroyRef, inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { isIdle, markActive, readLastActive } from './activity';
import { BooksStore } from './books.store';

/** How often activity is written down and the idle check runs. */
const TICK_MS = 30_000;

/**
 * Signs the owner out after a stretch without clicks, typing or scrolling, in
 * every open tab. Coming back to a closed browser later is caught at sign-in
 * time by the store. Demo mode has no login, so nothing happens there.
 */
@Injectable({ providedIn: 'root' })
export class IdleWatch {
  private readonly store = inject(BooksStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private lastWrite = 0;
  private started = false;

  start(): void {
    if (this.started || this.store.isDemo) return;
    this.started = true;
    const onActivity = () => {
      const now = Date.now();
      if (!this.store.user() || now - this.lastWrite < TICK_MS) return;
      // Activity after the limit doesn't count: the check signs out first.
      if (isIdle(readLastActive(), now)) return void this.check();
      this.lastWrite = now;
      markActive(now);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    for (const e of events)
      window.addEventListener(e, onActivity, { passive: true, capture: true });
    const onVisible = () => document.visibilityState === 'visible' && this.check();
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(() => this.check(), TICK_MS);
    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
      for (const e of events) window.removeEventListener(e, onActivity, { capture: true });
      document.removeEventListener('visibilitychange', onVisible);
    });
  }

  private async check(): Promise<void> {
    if (!this.store.user() || !isIdle(readLastActive())) return;
    await this.store.signOut();
    await this.router.navigateByUrl('/login?reason=idle');
  }
}
