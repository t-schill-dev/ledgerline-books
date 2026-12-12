import {
  ApplicationConfig,
  ErrorHandler,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { routes } from './app.routes';
import { provideBackend } from './core/backend.provider';
import { ErrorReporter, ReportingErrorHandler } from './core/error-report';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    provideBackend(),
    { provide: ErrorHandler, useClass: ReportingErrorHandler },
    provideAppInitializer(() => inject(ErrorReporter).install()),
  ],
};
