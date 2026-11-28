import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updateProfile,
  signOut,
  onAuthStateChanged,
  User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, googleProvider, OperationType, handleFirestoreError } from '../firebase';
import { UserProfile, EmailNotification, cleanUsername } from '../types';
import { apiService, getPreferredEndpoint } from '../services/apiService';

interface AuthContextType {
  user: UserProfile | null;
  userProfile: UserProfile | null;
  loading: boolean;
  authModalOpen: boolean;
  authModalMode: 'signin' | 'get_started';
  openAuthModal: (mode?: 'signin' | 'get_started', onSuccess?: () => void) => void;
  closeAuthModal: () => void;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (email: string, password: string, displayName?: string) => Promise<void>;
  resetPasswordWithEmail: (email: string) => Promise<void>;
  signInWithUsername: (username: string, password: string) => Promise<void>;
  registerWithUsername: (username: string, password: string, displayName?: string) => Promise<void>;
  signOutUser: () => void;
  updateUserProfileData: (displayName: string, username: string) => Promise<void>;
  editProfileModalOpen: boolean;
  setEditProfileModalOpen: (open: boolean) => void;
  recentEmails: EmailNotification[];
  sendAutomatedEmail: (emailData: {
    recipientEmail: string;
    recipientUid?: string;
    subject: string;
    type: 'welcome' | 'test_published' | 'submission_received' | 'weekly_summary';
    bodyText: string;
    meta?: any;
  }) => Promise<void>;
  emailDrawerOpen: boolean;
  setEmailDrawerOpen: (open: boolean) => void;
  signInAsAdminBypass?: () => Promise<void>;
  acceptTermsAndConditions?: () => Promise<void>;
  toggleEmailNotifications?: (enabled: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const LOCAL_SESSION_KEY = 'testcraft_user_session';
const LOCAL_EMAILS_KEY_PREFIX = 'testcraft_emails_';
const CUSTOM_PROFILE_PREFIX = 'testcraft_custom_profile_';

function buildUserProfileFromFirebase(fbUser: FirebaseUser): UserProfile {
  const email = (fbUser.email || '').trim().toLowerCase();
  const emailPrefix = email ? email.split('@')[0] : '';
  const defaultUsername = cleanUsername(
    emailPrefix || fbUser.displayName || `user_${fbUser.uid.slice(0, 6)}`
  ).toLowerCase();

  let savedCustom: { displayName?: string; username?: string } = {};
  try {
    const raw = localStorage.getItem(`${CUSTOM_PROFILE_PREFIX}${fbUser.uid}`);
    if (raw) savedCustom = JSON.parse(raw);
  } catch {}

  const finalUsername = savedCustom.username
    ? cleanUsername(savedCustom.username).toLowerCase()
    : defaultUsername;
  const finalDisplayName =
    savedCustom.displayName || fbUser.displayName || emailPrefix || finalUsername;

  return {
    uid: fbUser.uid,
    username: finalUsername,
    displayName: finalDisplayName,
    email: email || undefined,
    photoURL: fbUser.photoURL || undefined,
    role: 'instructor',
    createdAt: fbUser.metadata?.creationTime || new Date().toISOString(),
    lastLoginAt: fbUser.metadata?.lastSignInTime || new Date().toISOString(),
  };
}

async function syncAuthenticatedUserProfile(
  fbUser: FirebaseUser,
  baseProfile: UserProfile
): Promise<UserProfile> {
  let resolvedProfile: UserProfile = baseProfile;

  // 1. Sync with backend (/api/users/sync) using verified Firebase ID token (assigns admin role if env matches)
  try {
    const idToken = await fbUser.getIdToken();
    const res = await fetch(getPreferredEndpoint('/api/users/sync'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        username: baseProfile.username,
        displayName: baseProfile.displayName,
        email: baseProfile.email,
        photoURL: baseProfile.photoURL,
      }),
    });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      if (data?.user?.uid) {
        resolvedProfile = {
          ...baseProfile,
          ...data.user,
        };
      }
    }
  } catch {
    // Offline or static fallback — proceed to client Firestore sync
  }

  // 2. Persist/read user profile directly in Cloud Firestore (/users/{uid})
  try {
    const userRef = doc(db, 'users', fbUser.uid);
    const snap = await getDoc(userRef);
    const nowIso = new Date().toISOString();
    if (snap.exists()) {
      const existing = snap.data() as Partial<UserProfile>;
      const mergedRole: 'admin' | 'instructor' =
        resolvedProfile.role === 'admin' || existing.role === 'admin' ? 'admin' : 'instructor';
      resolvedProfile = {
        ...resolvedProfile,
        username: existing.username || resolvedProfile.username,
        displayName: existing.displayName || resolvedProfile.displayName,
        role: mergedRole,
        createdAt: existing.createdAt || resolvedProfile.createdAt,
        lastLoginAt: nowIso,
      };
      const updateDocPayload: Record<string, any> = {
        uid: fbUser.uid,
        username: String(resolvedProfile.username).slice(0, 128),
        displayName: String(resolvedProfile.displayName).slice(0, 200),
        role: existing.role === 'admin' ? 'admin' : 'instructor',
        createdAt: resolvedProfile.createdAt.slice(0, 64),
        lastLoginAt: nowIso,
      };
      if (resolvedProfile.email) updateDocPayload.email = resolvedProfile.email.slice(0, 200);
      if (resolvedProfile.photoURL) updateDocPayload.photoURL = resolvedProfile.photoURL.slice(0, 1000);
      await setDoc(userRef, updateDocPayload, { merge: true });
    } else {
      const createPayload: Record<string, any> = {
        uid: fbUser.uid,
        username: String(resolvedProfile.username).slice(0, 128),
        displayName: String(resolvedProfile.displayName).slice(0, 200),
        role: resolvedProfile.role === 'admin' ? 'admin' : 'instructor',
        createdAt: String(resolvedProfile.createdAt || nowIso).slice(0, 64),
        lastLoginAt: nowIso,
      };
      if (resolvedProfile.email) createPayload.email = resolvedProfile.email.slice(0, 200);
      if (resolvedProfile.photoURL) createPayload.photoURL = resolvedProfile.photoURL.slice(0, 1000);
      await setDoc(userRef, createPayload);
    }
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, `users/${fbUser.uid}`);
    } catch {
      // Do not block sign-in UI if Firestore rules/quota rejects optional profile sync
    }
  }

  return resolvedProfile;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'get_started'>('signin');
  const [pendingSuccessCallback, setPendingSuccessCallback] = useState<(() => void) | null>(null);
  const [recentEmails, setRecentEmails] = useState<EmailNotification[]>([]);
  const [emailDrawerOpen, setEmailDrawerOpen] = useState(false);
  const [editProfileModalOpen, setEditProfileModalOpen] = useState(false);

  const loadUserEmails = (uid: string) => {
    try {
      const cached = localStorage.getItem(`${LOCAL_EMAILS_KEY_PREFIX}${uid}`);
      if (cached) {
        setRecentEmails(JSON.parse(cached));
      }
    } catch {}
  };

  // Listen to Firebase Auth state (Google & Email/Password)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, fbUser => {
      if (fbUser) {
        const baseProfile = buildUserProfileFromFirebase(fbUser);
        setUserProfile(baseProfile);
        loadUserEmails(baseProfile.uid);
        try {
          localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(baseProfile));
        } catch {}
        syncAuthenticatedUserProfile(fbUser, baseProfile)
          .then(synced => {
            setUserProfile(synced);
            try {
              localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(synced));
            } catch {}
          })
          .catch(() => {});
      } else {
        // Check if there is a locally stored fallback session
        let restored = false;
        try {
          const cachedSession = localStorage.getItem(LOCAL_SESSION_KEY);
          if (cachedSession) {
            const parsed = JSON.parse(cachedSession);
            if (parsed && parsed.uid && String(parsed.uid).startsWith('usr_')) {
              setUserProfile(parsed);
              loadUserEmails(parsed.uid);
              restored = true;
            } else {
              localStorage.removeItem(LOCAL_SESSION_KEY);
            }
          }
        } catch {}
        if (!restored) {
          setUserProfile(null);
          setRecentEmails([]);
        }
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const openAuthModal = (mode: 'signin' | 'get_started' = 'signin', onSuccess?: () => void) => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
    if (onSuccess) {
      setPendingSuccessCallback(() => onSuccess);
    } else {
      setPendingSuccessCallback(null);
    }
  };

  const closeAuthModal = () => {
    setAuthModalOpen(false);
    setPendingSuccessCallback(null);
  };

  // Primary Google Sign-In via Firebase Popup
  const signInWithGoogle = async () => {
    const result = await signInWithPopup(auth, googleProvider);
    const profile = buildUserProfileFromFirebase(result.user);
    setUserProfile(profile);
    loadUserEmails(profile.uid);
    try {
      localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(profile));
    } catch {}
    closeAuthModal();

    if (pendingSuccessCallback) {
      pendingSuccessCallback();
      setPendingSuccessCallback(null);
    }
  };

  // Sign In with Email & Password (Firebase Auth + automatic account creation if new + fallback)
  const signInWithEmail = async (email: string, password: string) => {
    const cleanMail = email.trim().toLowerCase();
    const cleanPass = password.trim();
    const emailPrefix = cleanMail.split('@')[0] || cleanMail;

    try {
      const result = await signInWithEmailAndPassword(auth, cleanMail, cleanPass);
      const profile = buildUserProfileFromFirebase(result.user);
      setUserProfile(profile);
      loadUserEmails(profile.uid);
      try {
        localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(profile));
      } catch {}
      closeAuthModal();
      if (pendingSuccessCallback) {
        pendingSuccessCallback();
        setPendingSuccessCallback(null);
      }
    } catch (err: any) {
      // If user does not exist yet in Firebase Auth, seamlessly register them with this email & password
      if (err?.code === 'auth/user-not-found' || err?.code === 'auth/invalid-credential') {
        try {
          const created = await createUserWithEmailAndPassword(auth, cleanMail, cleanPass);
          const profile = buildUserProfileFromFirebase(created.user);
          setUserProfile(profile);
          loadUserEmails(profile.uid);
          try {
            localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(profile));
          } catch {}
          closeAuthModal();
          if (pendingSuccessCallback) {
            pendingSuccessCallback();
            setPendingSuccessCallback(null);
          }
          return;
        } catch (createErr: any) {
          // If email-already-in-use, it means the account exists and the password was wrong
          if (createErr?.code === 'auth/email-already-in-use') {
            throw err;
          }
          throw createErr;
        }
      }

      if (err?.code === 'auth/operation-not-allowed') {
        // Fallback if Email/Password provider isn't enabled in Firebase Console yet
        let user: UserProfile;
        try {
          user = await apiService.signInUser({
            username: emailPrefix,
            password: cleanPass,
          });
        } catch (signInErr: any) {
          if (String(signInErr?.message || '').includes('not found')) {
            user = await apiService.registerUser({
              username: emailPrefix,
              password: cleanPass,
              displayName: emailPrefix,
            });
          } else {
            throw signInErr;
          }
        }
        const enriched: UserProfile = { ...user, email: cleanMail };
        setUserProfile(enriched);
        loadUserEmails(enriched.uid);
        try {
          localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(enriched));
        } catch {}
        closeAuthModal();
        if (pendingSuccessCallback) {
          pendingSuccessCallback();
          setPendingSuccessCallback(null);
        }
        return;
      }
      throw err;
    }
  };

  // Register with Email, Password & Display Name (Firebase Auth + fallback)
  const registerWithEmail = async (email: string, password: string, displayName?: string) => {
    const cleanMail = email.trim().toLowerCase();
    const cleanPass = password.trim();
    const emailPrefix = cleanMail.split('@')[0] || 'user';
    const cleanName = displayName?.trim() || emailPrefix;

    try {
      const result = await createUserWithEmailAndPassword(auth, cleanMail, cleanPass);
      if (cleanName) {
        try {
          await updateProfile(result.user, { displayName: cleanName });
        } catch {}
      }
      try {
        localStorage.setItem(
          `${CUSTOM_PROFILE_PREFIX}${result.user.uid}`,
          JSON.stringify({
            displayName: cleanName,
            username: cleanUsername(emailPrefix).toLowerCase(),
          })
        );
      } catch {}
      const profile = buildUserProfileFromFirebase(result.user);
      profile.displayName = cleanName;
      setUserProfile(profile);
      loadUserEmails(profile.uid);
      try {
        localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(profile));
      } catch {}
      closeAuthModal();
      if (pendingSuccessCallback) {
        pendingSuccessCallback();
        setPendingSuccessCallback(null);
      }
    } catch (err: any) {
      if (err?.code === 'auth/operation-not-allowed') {
        // Fallback if Email/Password provider isn't enabled in Firebase Console yet
        const user = await apiService.registerUser({
          username: emailPrefix,
          password: cleanPass,
          displayName: cleanName,
        });
        const enriched: UserProfile = { ...user, email: cleanMail, displayName: cleanName };
        setUserProfile(enriched);
        loadUserEmails(enriched.uid);
        try {
          localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(enriched));
        } catch {}
        closeAuthModal();
        if (pendingSuccessCallback) {
          pendingSuccessCallback();
          setPendingSuccessCallback(null);
        }
        return;
      }
      throw err;
    }
  };

  // Send Password Reset Email via Firebase Auth
  const resetPasswordWithEmail = async (email: string) => {
    const cleanMail = email.trim().toLowerCase();
    await sendPasswordResetEmail(auth, cleanMail);
  };

  // Legacy Username & Password fallback
  const signInWithUsername = async (username: string, password: string) => {
    const rawUname = username.trim().replace(/^@/, '');
    const user = await apiService.signInUser({
      username: rawUname,
      password: password.trim(),
    });

    setUserProfile(user);
    loadUserEmails(user.uid);
    closeAuthModal();

    if (pendingSuccessCallback) {
      pendingSuccessCallback();
      setPendingSuccessCallback(null);
    }
  };

  const registerWithUsername = async (username: string, password: string, displayName?: string) => {
    const rawUname = username.trim().replace(/^@/, '');
    const user = await apiService.registerUser({
      username: rawUname,
      password: password.trim(),
      displayName: displayName?.trim() || rawUname,
    });

    setUserProfile(user);
    loadUserEmails(user.uid);
    closeAuthModal();

    if (pendingSuccessCallback) {
      pendingSuccessCallback();
      setPendingSuccessCallback(null);
    }
  };

  const signOutUser = () => {
    signOut(auth).catch(() => {});
    try {
      localStorage.removeItem(LOCAL_SESSION_KEY);
      sessionStorage.removeItem(LOCAL_SESSION_KEY);
    } catch {}
    setUserProfile(null);
    setRecentEmails([]);
    closeAuthModal();
  };

  const updateUserProfileData = async (displayName: string, username: string) => {
    if (!userProfile) return;
    const cleanUname = cleanUsername(username).toLowerCase();
    const cleanName = displayName.trim() || userProfile.displayName;

    try {
      localStorage.setItem(
        `${CUSTOM_PROFILE_PREFIX}${userProfile.uid}`,
        JSON.stringify({ displayName: cleanName, username: cleanUname })
      );
    } catch {}

    const updatedProfile: UserProfile = {
      ...userProfile,
      displayName: cleanName,
      username: cleanUname,
    };

    setUserProfile(updatedProfile);

    if (auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        await fetch(getPreferredEndpoint('/api/auth/profile'), {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            username: cleanUname,
            displayName: cleanName,
          }),
        });
      } catch (e) {
        console.warn('Profile update warning:', e);
      }

      try {
        await setDoc(
          doc(db, 'users', auth.currentUser.uid),
          {
            uid: auth.currentUser.uid,
            username: cleanUname.slice(0, 128),
            displayName: cleanName.slice(0, 200),
            lastLoginAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (e) {
        try {
          handleFirestoreError(e, OperationType.UPDATE, `users/${auth.currentUser.uid}`);
        } catch {}
      }
    }
  };

  const sendAutomatedEmail = async (emailData: {
    recipientEmail: string;
    recipientUid?: string;
    subject: string;
    type: 'welcome' | 'test_published' | 'submission_received' | 'weekly_summary';
    bodyText: string;
    meta?: any;
  }) => {
    const newEmail: EmailNotification = {
      id: `mail_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      recipientEmail: emailData.recipientEmail,
      recipientUid: emailData.recipientUid || userProfile?.uid || 'user',
      subject: emailData.subject,
      type: emailData.type,
      bodyText: emailData.bodyText,
      sentAt: new Date().toISOString(),
      status: 'delivered',
      meta: emailData.meta,
    };

    setRecentEmails((prev: EmailNotification[]) => {
      const updated = [newEmail, ...prev].slice(0, 30);
      if (emailData.recipientUid || userProfile?.uid) {
        const uid = emailData.recipientUid || userProfile?.uid;
        localStorage.setItem(`${LOCAL_EMAILS_KEY_PREFIX}${uid}`, JSON.stringify(updated));
      }
      return updated;
    });
  };

  const signInAsAdminBypass = async () => {
    await signInWithGoogle();
  };

  return (
    <AuthContext.Provider
      value={{
        user: userProfile,
        userProfile,
        loading,
        authModalOpen,
        authModalMode,
        openAuthModal,
        closeAuthModal,
        signInWithGoogle,
        signInWithEmail,
        registerWithEmail,
        resetPasswordWithEmail,
        signInWithUsername,
        registerWithUsername,
        signOutUser,
        updateUserProfileData,
        editProfileModalOpen,
        setEditProfileModalOpen,
        recentEmails,
        sendAutomatedEmail,
        emailDrawerOpen,
        setEmailDrawerOpen,
        signInAsAdminBypass,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
