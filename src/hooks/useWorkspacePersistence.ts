import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { User } from 'firebase/auth';
import {
  ensureUserProfile,
  loadCloudUserSettings,
  loadGuestShares,
  loadGuestWorkspace,
  loadGuestWorkspaceAsync,
  subscribeCustomRoles,
  subscribeSavedSkills,
  subscribeStorageWarning,
  subscribeUserPublicShares,
  subscribeUserThreads,
} from '../lib/storage';
import type {
  ChatMessage,
  ChatThread,
  PublicShareSnapshot,
  RoleItem,
  SkillItem,
  UserSettings,
} from '../types/ultron';

export interface UseWorkspacePersistenceParams {
  authReady: boolean;
  user: User | null;
  activeAuthUidRef: MutableRefObject<string | null>;
  cloudThreadIdsRef: MutableRefObject<Set<string>>;
  pendingCloudThreadIdsRef: MutableRefObject<Set<string>>;
  setThreads: Dispatch<SetStateAction<ChatThread[]>>;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setMessagesByThread: Dispatch<SetStateAction<Record<string, ChatMessage[]>>>;
  setCustomRoles: Dispatch<SetStateAction<RoleItem[]>>;
  setSavedSkills: Dispatch<SetStateAction<SkillItem[]>>;
  setBuiltInSkillStates: Dispatch<SetStateAction<Record<string, boolean>>>;
  setSettings: Dispatch<SetStateAction<UserSettings>>;
  setPublicShares: Dispatch<SetStateAction<PublicShareSnapshot[]>>;
  onAccountSwitchReset: () => void;
}

export function useWorkspacePersistence({
  authReady,
  user,
  activeAuthUidRef,
  cloudThreadIdsRef,
  pendingCloudThreadIdsRef,
  setThreads,
  setActiveThreadId,
  setMessagesByThread,
  setCustomRoles,
  setSavedSkills,
  setBuiltInSkillStates,
  setSettings,
  setPublicShares,
  onAccountSwitchReset,
}: UseWorkspacePersistenceParams) {
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const onAccountSwitchResetRef = useRef(onAccountSwitchReset);
  onAccountSwitchResetRef.current = onAccountSwitchReset;
  const dismissStorageWarning = useCallback(() => setStorageWarning(null), []);

  useEffect(() => {
    return subscribeStorageWarning((warning) => {
      setStorageWarning(warning);
    });
  }, []);

  useEffect(() => {
    if (!authReady) return;

    if (!user) {
      activeAuthUidRef.current = null;
      cloudThreadIdsRef.current.clear();
      pendingCloudThreadIdsRef.current.clear();

      // Immediate synchronous paint from localStorage mirror
      const initialGuest = loadGuestWorkspace();
      setThreads(initialGuest.threads);
      setMessagesByThread(initialGuest.messagesByThread);
      setCustomRoles(initialGuest.customRoles);
      setSavedSkills(initialGuest.savedSkills);
      setBuiltInSkillStates(initialGuest.builtInSkillStates);
      setSettings(initialGuest.settings);
      setPublicShares(loadGuestShares());
      setActiveThreadId(null);

      // Hydrate primary workspace asynchronously from IndexedDB (with one-time migration)
      let cancelled = false;
      void loadGuestWorkspaceAsync().then((idbGuest) => {
        if (cancelled) return;
        setThreads(idbGuest.threads);
        setMessagesByThread(idbGuest.messagesByThread);
        setCustomRoles(idbGuest.customRoles);
        setSavedSkills(idbGuest.savedSkills);
        setBuiltInSkillStates(idbGuest.builtInSkillStates);
        setSettings(idbGuest.settings);
      });

      return () => {
        cancelled = true;
      };
    }

    if (activeAuthUidRef.current !== user.uid) {
      activeAuthUidRef.current = user.uid;
      cloudThreadIdsRef.current.clear();
      pendingCloudThreadIdsRef.current.clear();
      setActiveThreadId(null);
      setThreads([]);
      setMessagesByThread({});
      setCustomRoles([]);
      setSavedSkills([]);
      setPublicShares([]);
      onAccountSwitchResetRef.current();
    }

    let cancelled = false;
    void ensureUserProfile(user).catch(() => {});
    void loadCloudUserSettings(user.uid)
      .then((cloudSettings) => {
        if (!cancelled) setSettings(cloudSettings);
      })
      .catch(() => {});

    const unsubThreads = subscribeUserThreads(user.uid, (list) => {
      if (cancelled) return;
      const nextCloudIds = new Set(list.map((t) => t.id));
      for (const id of nextCloudIds) {
        pendingCloudThreadIdsRef.current.delete(id);
      }
      for (const pendingId of pendingCloudThreadIdsRef.current) {
        nextCloudIds.add(pendingId);
      }
      cloudThreadIdsRef.current = nextCloudIds;
      setThreads(list);
      setActiveThreadId((curr) => (curr && !nextCloudIds.has(curr) ? null : curr));
    });
    const unsubRoles = subscribeCustomRoles(user.uid, (list) => {
      if (!cancelled) setCustomRoles(list);
    });
    const unsubSkills = subscribeSavedSkills(user.uid, (list) => {
      if (!cancelled) setSavedSkills(list);
    });
    const unsubShares = subscribeUserPublicShares(user.uid, (list) => {
      if (!cancelled) setPublicShares(list);
    });

    return () => {
      cancelled = true;
      unsubThreads();
      unsubRoles();
      unsubSkills();
      unsubShares();
    };
  }, [
    authReady,
    user,
    activeAuthUidRef,
    cloudThreadIdsRef,
    pendingCloudThreadIdsRef,
    setThreads,
    setActiveThreadId,
    setMessagesByThread,
    setCustomRoles,
    setSavedSkills,
    setBuiltInSkillStates,
    setSettings,
    setPublicShares,
  ]);

  return {
    storageWarning,
    dismissStorageWarning,
  };
}
