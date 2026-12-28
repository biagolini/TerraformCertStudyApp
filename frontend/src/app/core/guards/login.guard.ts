import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const loginGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  // Offline-safe: a session stored on the device opens the app; a session
  // Cognito rejects is cleared by AuthService before it sends the user here.
  return auth.hasStoredSession() ? router.parseUrl('/') : true;
};
