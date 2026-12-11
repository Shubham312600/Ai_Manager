import { Capacitor, registerPlugin } from '@capacitor/core';
import { initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { AgentMessage, ApkAnalysisReport, ProjectAuditReport, UserBookmark } from '../types/workstation';
import { buildCloudChatMessagePayload, sanitizeChatMessageId } from '../utils/chatHistory';
import {
  buildCloudApkRecordPayload,
  buildCloudWorkspaceFilePayload,
  pathToFirestoreDocId,
  type CloudApkRecord,
  type CloudWorkspaceFileRecord,
  type CompactApkAiSnapshot,
} from '../utils/cloudSyncHelpers';

// Google Workspace OAuth scopes (Drive, Picker, and Gmail) — all configured in OAuth client
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.labels',
];

export const DRIVE_SCOPES = WORKSPACE_SCOPES;

interface GoogleWorkspaceAuthPluginInterface {
  authorizeWorkspace(options: { scopes: string[] }): Promise<{ accessToken: string; grantedScopes?: string[] }>;
  getSigningSha1(): Promise<{ packageName: string; sha1: string }>;
}

const GoogleWorkspaceAuth = registerPlugin<GoogleWorkspaceAuthPluginInterface>('GoogleWorkspaceAuth');

export function isNativeCapacitorApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function getNativeAndroidSigningInfo(): Promise<{ packageName: string; sha1: string } | null> {
  if (!isNativeCapacitorApp()) return null;
  try {
    return await GoogleWorkspaceAuth.getSigningSha1();
  } catch {
    return { packageName: 'com.aimanager.workstation', sha1: 'Rebuild APK to read signing SHA-1' };
  }
}

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Sign-in was cancelled before completing.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not authorized in Firebase Auth. Open the deployed web app URL or add this domain in Firebase Console → Authentication → Settings → Authorized domains.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'This sign-in method is not enabled in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Invalid email or password. Double-check your credentials or create a new account.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'An account with this email already exists. Switch to Sign In instead.';
  }
  if (code === 'auth/weak-password') {
    return 'Password must be at least 6 characters long.';
  }
  if (code === 'auth/invalid-email') {
    return 'Please enter a valid email address.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Firebase Auth. Check your internet connection and retry.';
  }
  return rawMessage || 'Authentication failed. Please try again.';
}

const app = initializeApp(firebaseConfig);
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId || '';
const configuredDbId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = configuredDbId ? getFirestore(app, configuredDbId) : getFirestore(app);
export const auth = getAuth(app);

// Strictly in-memory Google Workspace OAuth access token (never stored in localStorage/sessionStorage or sent to Gemini)
let cachedWorkspaceAccessToken: string | null = null;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  if (!configuredDbId) {
    return false;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      return false;
    }
    return true;
  }
}

export function subscribeAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedWorkspaceAccessToken = null;
    }
    callback(user);
  });
}

/**
 * Completes a pending redirect-based Google Sign-In on mobile web browsers.
 */
export async function completePendingRedirectSignIn(): Promise<{ user: User; driveToken: string | null } | null> {
  if (isNativeCapacitorApp()) return null;
  try {
    const result = await getRedirectResult(auth);
    if (!result?.user) return null;
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedWorkspaceAccessToken = credential.accessToken;
    }
    await ensureUserProfile(result.user).catch(() => {});
    return { user: result.user, driveToken: cachedWorkspaceAccessToken };
  } catch {
    return null;
  }
}

/**
 * Standard Google Sign-In (separate from Workspace Drive/Gmail authorization).
 * Uses popup on desktop web, redirect fallback if popups are blocked, and avoids
 * launching broken external Chrome auth handlers from inside Capacitor Android WebView.
 */
export async function signInWithGoogleAccount(): Promise<User | null> {
  if (isNativeCapacitorApp()) {
    throw new Error(
      'Google browser popups cannot complete inside a standalone Android WebView. Use Email & Password sign-in below, or open the web app in Chrome to sign in with Google.',
    );
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = await signInWithPopup(auth, provider);
    await ensureUserProfile(result.user).catch(() => {});
    return result.user;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw new Error(formatFirebaseAuthError(err));
  }
}

/**
 * Email & Password Sign-In (works natively inside Android APK WebView and all browsers).
 */
export async function signInWithEmailAccount(email: string, password: string): Promise<User> {
  try {
    const result = await signInWithEmailAndPassword(auth, email.trim(), password);
    await ensureUserProfile(result.user).catch(() => {});
    return result.user;
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }
}

/**
 * Email & Password Registration (works natively inside Android APK WebView and all browsers).
 */
export async function registerWithEmailAccount(email: string, password: string): Promise<User> {
  try {
    const result = await createUserWithEmailAndPassword(auth, email.trim(), password);
    void sendEmailVerification(result.user).catch(() => {});
    await ensureUserProfile(result.user).catch(() => {});
    return result.user;
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }
}

export async function sendPasswordReset(email: string): Promise<void> {
  try {
    await sendPasswordResetEmail(auth, email.trim());
  } catch (err) {
    throw new Error(formatFirebaseAuthError(err));
  }
}

/**
 * Explicit Google Workspace authorization requesting Drive, Picker, and Gmail scopes,
 * caching the OAuth access token strictly in memory.
 * On Android APK builds, invokes the native Google Play Services AuthorizationClient
 * instead of an embedded WebView popup (which Google permanently blocks).
 */
export async function connectGoogleWorkspace(): Promise<{ user: User | null; accessToken: string } | null> {
  if (isNativeCapacitorApp()) {
    try {
      const nativeResult = await GoogleWorkspaceAuth.authorizeWorkspace({ scopes: WORKSPACE_SCOPES });
      if (!nativeResult?.accessToken) {
        throw new Error('Google Play Services authorization completed, but no access token was returned.');
      }
      cachedWorkspaceAccessToken = nativeResult.accessToken;
      return { user: auth.currentUser, accessToken: cachedWorkspaceAccessToken };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('UNIMPLEMENTED') || msg.includes('not implemented')) {
        throw new Error(
          'Install the latest rebuilt Android APK to enable native Google Play Services Workspace sign-in.',
        );
      }
      throw new Error(msg || 'Native Android Google Workspace authorization failed.');
    }
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  for (const scope of WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Workspace authorization succeeded, but no OAuth access token was returned.');
    }
    cachedWorkspaceAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedWorkspaceAccessToken };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw new Error(formatFirebaseAuthError(err));
  }
}

export const connectGoogleDrive = connectGoogleWorkspace;

export function getWorkspaceAccessToken(): string | null {
  return cachedWorkspaceAccessToken;
}

export const getDriveAccessToken = getWorkspaceAccessToken;

export function disconnectGoogleWorkspace(): void {
  cachedWorkspaceAccessToken = null;
}

export const disconnectGoogleDrive = disconnectGoogleWorkspace;

export async function signOutAccount(): Promise<void> {
  cachedWorkspaceAccessToken = null;
  await signOut(auth);
}

export async function fetchUserProfile(
  uid: string,
): Promise<{ displayName: string; activeModel: string; dualPaneDefault: boolean } | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      displayName: typeof data.displayName === 'string' ? data.displayName : 'Developer',
      activeModel: typeof data.activeModel === 'string' ? data.activeModel : 'gemini-3.5-flash-lite',
      dualPaneDefault: typeof data.dualPaneDefault === 'boolean' ? data.dualPaneDefault : true,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function ensureUserProfile(user: User): Promise<void> {
  const existing = await fetchUserProfile(user.uid).catch(() => null);
  if (existing) return;
  await syncUserProfile(user, 'gemini-3.5-flash-lite', true);
}

export async function syncUserProfile(user: User, activeModel: string, dualPaneDefault: boolean): Promise<void> {
  const path = `users/${user.uid}`;
  try {
    await setDoc(
      doc(db, 'users', user.uid),
      {
        ownerId: user.uid,
        displayName: (user.displayName || user.email || 'Developer').slice(0, 120),
        activeModel: activeModel.slice(0, 80),
        dualPaneDefault,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchCloudBookmarks(uid: string): Promise<UserBookmark[]> {
  const path = `users/${uid}/bookmarks`;
  try {
    const q = query(collection(db, 'users', uid, 'bookmarks'), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        label: String(data.label ?? ''),
        path: String(data.path ?? ''),
        kind: (data.kind as UserBookmark['kind']) || 'folder',
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveCloudBookmark(uid: string, bookmark: Omit<UserBookmark, 'createdAt'>): Promise<void> {
  const safeId = bookmark.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const path = `users/${uid}/bookmarks/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'bookmarks', safeId), {
      ownerId: uid,
      label: bookmark.label.slice(0, 100),
      path: bookmark.path.slice(0, 300),
      kind: bookmark.kind,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteCloudBookmark(uid: string, bookmarkId: string): Promise<void> {
  const path = `users/${uid}/bookmarks/${bookmarkId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'bookmarks', bookmarkId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveCloudAuditSummary(uid: string, report: ProjectAuditReport): Promise<void> {
  const safeId = report.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const path = `users/${uid}/audits/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'audits', safeId), {
      ownerId: uid,
      targetPath: report.targetPath.slice(0, 240),
      modelUsed: report.modelUsed.slice(0, 80),
      summary: report.summary.slice(0, 1500),
      findingCount: Math.min(500, report.findings.length),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchCloudChatHistory(uid: string): Promise<AgentMessage[]> {
  const path = `users/${uid}/chatMessages`;
  try {
    const q = query(collection(db, 'users', uid, 'chatMessages'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const role = data.role === 'user' || data.role === 'assistant' ? data.role : 'assistant';
        const msg: AgentMessage = {
          id: d.id,
          role,
          content: String(data.content ?? ''),
          timestamp:
            typeof data.clientTimestamp === 'string' && data.clientTimestamp
              ? data.clientTimestamp
              : data.createdAt?.toDate
                ? data.createdAt.toDate().toISOString()
                : new Date().toISOString(),
        };
        if (typeof data.model === 'string' && data.model) {
          msg.model = data.model;
        }
        if (typeof data.error === 'string' && data.error) {
          msg.error = data.error;
        }
        return msg;
      })
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveCloudChatMessage(uid: string, message: AgentMessage): Promise<void> {
  const safeId = sanitizeChatMessageId(message.id);
  const path = `users/${uid}/chatMessages/${safeId}`;
  try {
    const payload = buildCloudChatMessagePayload(uid, message);
    await setDoc(doc(db, 'users', uid, 'chatMessages', safeId), {
      ...payload,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function clearCloudChatHistory(uid: string): Promise<void> {
  const path = `users/${uid}/chatMessages`;
  try {
    const q = query(collection(db, 'users', uid, 'chatMessages'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    await Promise.all(snap.docs.map((d) => deleteDoc(doc(db, 'users', uid, 'chatMessages', d.id))));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchCloudWorkspaceFiles(uid: string): Promise<CloudWorkspaceFileRecord[]> {
  const path = `users/${uid}/workspaceFiles`;
  try {
    const q = query(collection(db, 'users', uid, 'workspaceFiles'), where('ownerId', '==', uid), limit(150));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const encoding =
          data.encoding === 'utf8' || data.encoding === 'base64' || data.encoding === 'metadata-only'
            ? data.encoding
            : 'metadata-only';
        return {
          id: d.id,
          path: String(data.path ?? ''),
          name: String(data.name ?? ''),
          isDirectory: Boolean(data.isDirectory),
          isBinary: Boolean(data.isBinary),
          size: typeof data.size === 'number' ? data.size : 0,
          content: typeof data.content === 'string' ? data.content : '',
          encoding,
          updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
        };
      })
      .filter((f) => Boolean(f.path));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveCloudWorkspaceFile(
  uid: string,
  input: {
    path: string;
    isDirectory?: boolean;
    isBinary?: boolean;
    size?: number;
    content?: string;
    encoding?: 'utf8' | 'base64' | 'metadata-only';
  },
): Promise<void> {
  const docId = pathToFirestoreDocId(input.path, 'f');
  const path = `users/${uid}/workspaceFiles/${docId}`;
  try {
    const payload = buildCloudWorkspaceFilePayload(uid, input);
    await setDoc(doc(db, 'users', uid, 'workspaceFiles', docId), {
      ...payload,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteCloudWorkspaceFile(uid: string, relPath: string): Promise<void> {
  const docId = pathToFirestoreDocId(relPath, 'f');
  const path = `users/${uid}/workspaceFiles/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'workspaceFiles', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchCloudApkRecords(uid: string): Promise<CloudApkRecord[]> {
  const path = `users/${uid}/apkRecords`;
  try {
    const q = query(collection(db, 'users', uid, 'apkRecords'), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        let summary: CompactApkAiSnapshot | null = null;
        if (typeof data.summaryJson === 'string' && data.summaryJson.trim()) {
          try {
            summary = JSON.parse(data.summaryJson) as CompactApkAiSnapshot;
          } catch {
            summary = null;
          }
        }
        return {
          id: d.id,
          path: String(data.path ?? ''),
          fileName: String(data.fileName ?? ''),
          packageName: String(data.packageName ?? ''),
          versionName: String(data.versionName ?? ''),
          versionCode: String(data.versionCode ?? ''),
          appLabel: String(data.appLabel ?? ''),
          fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
          sha256: String(data.sha256 ?? ''),
          summary,
          updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
        };
      })
      .filter((r) => Boolean(r.path));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveCloudApkRecord(uid: string, report: ApkAnalysisReport): Promise<void> {
  const docId = pathToFirestoreDocId(report.originalPath, 'apk');
  const path = `users/${uid}/apkRecords/${docId}`;
  try {
    const payload = buildCloudApkRecordPayload(uid, report);
    await setDoc(doc(db, 'users', uid, 'apkRecords', docId), {
      ...payload,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteCloudApkRecord(uid: string, relPath: string): Promise<void> {
  const docId = pathToFirestoreDocId(relPath, 'apk');
  const path = `users/${uid}/apkRecords/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'apkRecords', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
