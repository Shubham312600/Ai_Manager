# AI Manager Firestore Security Specification

## Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`bookmarks`, `audits`, `chatMessages`, `workspaceFiles`, `apkRecords`) belongs exclusively to `userId` (`request.auth.uid == userId && incoming().ownerId == request.auth.uid`).
2. All writes require authentication, strict key allowlists (`hasAll` + `hasOnly`), bounded string lengths matching `firebase-blueprint.json`, valid path IDs (`^[a-zA-Z0-9_\-]+$`), server timestamps (`request.time`), and immutable `ownerId` / `createdAt`.
3. No blanket `isSignedIn()` reads or list queries exist anywhere in the ruleset; every `allow list` validates both the parent path owner and `resource.data.ownerId == request.auth.uid`.

## Dirty Dozen Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. Unauthenticated read of `/users/alice`
2. Cross-user read by `bob` on `/users/alice/bookmarks/bm1` or `/users/alice/workspaceFiles/f1`
3. Cross-user list query by `bob` on `/users/alice/audits`, `/users/alice/chatMessages`, `/users/alice/workspaceFiles`, or `/users/alice/apkRecords`
4. Identity spoofing: `alice` creating `/users/alice/workspaceFiles/f1` with `ownerId: "bob"`
5. Shadow field injection: `alice` creating `/users/alice/apkRecords/a1` with extra ghost field `isAdmin: true`
6. Value poisoning: `alice` updating `/users/alice` with `activeModel` exceeding 80 chars
7. ID poisoning: `alice` creating `/users/alice/workspaceFiles/invalid$id!with%badchars`
8. Immutable chat mutation: `alice` attempting to update an existing `/users/alice/chatMessages/m1` document
9. Invalid enum value: `alice` creating workspaceFile with `encoding: "executable"` or bookmark with `kind: "root_shell"`
10. Immutable field mutation: `alice` updating `createdAt` or `ownerId` on an existing bookmark or workspaceFile
11. Oversized payload DoW: `alice` creating workspaceFile with `content` > 120000 chars or apkRecord with `summaryJson` > 180000 chars
12. Unlisted collection write: `alice` writing to `/arbitrary_collection/doc1` (caught by default-deny catch-all)
