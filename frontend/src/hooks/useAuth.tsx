import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { GoogleAuthProvider, signInWithPopup, signOut } from "firebase/auth";
import { firebaseAuth } from "@/lib/firebase";
import {
  authApi,
  getStoredToken,
  getStoredUser,
  setStoredToken,
  setStoredUser,
} from "@/services/api";
import type { LanguageCode, UserProfile } from "@/types/index";

interface AuthContextValue {
  user: UserProfile | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  register: (payload: {
    full_name: string;
    email: string;
    password: string;
    preferred_language: LanguageCode;
  }) => Promise<UserProfile>;
  logout: () => Promise<void>;
  updateProfile: (payload: {
    full_name?: string;
    preferred_language?: LanguageCode;
    voice_enabled?: boolean;
  }) => Promise<UserProfile>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(() => {
    const token = getStoredToken();
    return token ? getStoredUser() : null;
  });
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    const token = getStoredToken();
    return Boolean(token && !getStoredUser());
  });

  const loadSession = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setStoredUser(null);
      setUser(null);
      setIsLoading(false);
      return;
    }
    try {
      const profile = await authApi.getMe();
      setStoredUser(profile);
      setUser(profile);
    } catch (err: unknown) {
      const statusCode = (err as { response?: { status?: number } })?.response?.status;
      if (statusCode === 401) {
        setStoredToken(null);
        setStoredUser(null);
        setUser(null);
      }
      // On network errors / backend temporarily unavailable, preserve stored login session
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  useEffect(() => {
    const handleUnauthorized = () => {
      setStoredToken(null);
      setStoredUser(null);
      setUser(null);
    };
    window.addEventListener("jarvis:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("jarvis:unauthorized", handleUnauthorized);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await authApi.login({ email, password });
    setStoredToken(res.access_token);
    setStoredUser(res.user);
    setUser(res.user);
  }, []);

  const loginWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const cred = await signInWithPopup(firebaseAuth, provider);
    const idToken = await cred.user.getIdToken();
    const res = await authApi.googleLogin(idToken);
    setStoredToken(res.access_token);
    setStoredUser(res.user);
    setUser(res.user);
  }, []);

  const register = useCallback(
    async (payload: {
      full_name: string;
      email: string;
      password: string;
      preferred_language: LanguageCode;
    }): Promise<UserProfile> => {
      const res = await authApi.register(payload);
      // Do not auto-login after signup; require explicit Sign In with created credentials.
      setStoredToken(null);
      setStoredUser(null);
      setUser(null);
      return res.user;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      if (getStoredToken()) {
        await authApi.logout();
      }
      await signOut(firebaseAuth).catch(() => {});
    } catch {
      // Always clear local session on Sign Out even if server/token already expired
    } finally {
      setStoredToken(null);
      setStoredUser(null);
      setUser(null);
    }
  }, []);

  const updateProfile = useCallback(
    async (payload: {
      full_name?: string;
      preferred_language?: LanguageCode;
      voice_enabled?: boolean;
    }) => {
      const updated = await authApi.updateMe(payload);
      setStoredUser(updated);
      setUser(updated);
      return updated;
    },
    []
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: Boolean(user),
        login,
        loginWithGoogle,
        register,
        logout,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside an AuthProvider");
  }
  return ctx;
}
