import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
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
import type { ProjectAuditReport, UserBookmark } from '../types/workstation';

export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive'];

const PROVISIONED_FIRESTORE_DB_ID = 'ai-studio-aimanager-ff30b7ea-b300-4b7f-ae78-bfe55eb8483e';
const app = initializeApp(firebaseConfig);
const firestoreDbId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || PROVISIONED_FIRESTORE_DB_ID;
export const db = getFirestore(app, firestoreDbId);
export const auth = getAuth(app);

// Strictly in-memory Google Drive OAuth access token (never stored in localStorage/sessionStorage or sent to Gemini)
let cachedDriveAccessToken: string | null = null;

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
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firebase Firestore client appears offline — verify firebase-applet-config.json.');
      return false;
    }
    return true; // Expected permission-denied on non-existent test doc confirms live connectivity
  }
}

export function subscribeAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedDriveAccessToken = null;
    }
    callback(user);
  });
}

/**
 * Standard Google Sign-In (separate from Google Drive authorization per Part 20).
 */
export async function signInWithGoogleAccount(): Promise<User> {
  const provider = new GoogleAuthProvider();
  const result = await signInWithPopup(auth, provider);
  await syncUserProfile(result.user, 'gemini-3.5-flash-lite', true);
  return result.user;
}

/**
 * Explicit Google Drive authorization requesting Drive scope and caching the OAuth token in memory only.
 */
export async function connectGoogleDrive(): Promise<{ user: User; accessToken: string }> {
  const provider = new GoogleAuthProvider();
  for (const scope of DRIVE_SCOPES) {
    provider.addScope(scope);
  }
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Google Drive authorization succeeded, but no OAuth access token was returned.');
  }
  cachedDriveAccessToken = credential.accessToken;
  return { user: result.user, accessToken: cachedDriveAccessToken };
}

export function getDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function disconnectGoogleDrive(): void {
  cachedDriveAccessToken = null;
}

export async function signOutAccount(): Promise<void> {
  cachedDriveAccessToken = null;
  await signOut(auth);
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
