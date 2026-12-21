import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  clearGoogleDriveAccessToken,
  connectGoogleDrive,
  signInWithGoogle,
  signOutUser,
  subscribeGoogleDriveToken,
} from '../lib/firebase';
import { buildAuthApiHeaders } from '../lib/storage';
import { setVoiceAuthHeadersProvider } from '../lib/voiceEngine';

export interface UseAuthSessionOptions {
  onBeforeSignOut?: () => void;
  onAfterSignOut?: () => void;
}

export function useAuthSession(options?: UseAuthSessionOptions) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [guestConfirmed, setGuestConfirmed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('ultron_guest_confirmed') === '1';
    } catch {
      return false;
    }
  });
  const [authError, setAuthError] = useState('');
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(null);

  useEffect(() => {
    return subscribeGoogleDriveToken((token) => {
      setDriveAccessToken(token);
    });
  }, []);

  useEffect(() => {
    setVoiceAuthHeadersProvider(() => buildAuthApiHeaders(auth.currentUser));
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return () => {
      setVoiceAuthHeadersProvider(null);
      unsub();
    };
  }, []);

  const handleGoogleSignIn = useCallback(async () => {
    setAuthError('');
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in could not be completed.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    }
  }, []);

  const handleConnectGoogleDrive = useCallback(async (): Promise<string | null> => {
    setAuthError('');
    try {
      const { accessToken } = await connectGoogleDrive();
      setDriveAccessToken(accessToken);
      return accessToken;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google Drive connection could not be completed.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
      return null;
    }
  }, []);

  const handleContinueAsGuest = useCallback(() => {
    setGuestConfirmed(true);
    try {
      sessionStorage.setItem('ultron_guest_confirmed', '1');
    } catch {
      // Ignore storage error
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    options?.onBeforeSignOut?.();
    clearGoogleDriveAccessToken();
    setDriveAccessToken(null);
    setAuthError('');
    try {
      await signOutUser();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not complete sign-out.';
      setAuthError(msg);
    } finally {
      options?.onAfterSignOut?.();
    }
  }, [options]);

  return {
    user,
    authReady,
    guestConfirmed,
    setGuestConfirmed,
    authError,
    setAuthError,
    driveAccessToken,
    setDriveAccessToken,
    handleGoogleSignIn,
    handleConnectGoogleDrive,
    handleContinueAsGuest,
    handleSignOut,
  };
}
