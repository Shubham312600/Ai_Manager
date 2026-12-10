# AI Manager Firestore Security Specification

## Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`bookmarks`, `audits`) belongs exclusively to `userId` (`request.auth.uid == userId && incoming().ownerId == request.auth.uid`).
2. All writes require verified Google authentication (`request.auth.token.email_verified == true`), strict key allowlists (`hasAll` + `hasOnly`), bounded string lengths matching `firebase-blueprint.json`, valid path IDs (`^[a-zA-Z0-9_\-]+$`), and immutable `ownerId` / `createdAt`.
3. No blanket `isSignedIn()` reads or list queries exist anywhere in the ruleset; every `allow list` validates both the parent path owner and `resource.data.ownerId == request.auth.uid`.

## Dirty Dozen Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. Unauthenticated read of `/users/alice`
2. Cross-user read by `bob` on `/users/alice/bookmarks/bm1`
3. Cross-user list query by `bob` on `/users/alice/audits`
4. Identity spoofing: `alice` creating `/users/alice/bookmarks/bm1` with `ownerId: "bob"`
5. Shadow field injection: `alice` creating `/users/alice` with extra ghost field `isAdmin: true`
6. Value poisoning: `alice` updating `/users/alice` with `activeModel` exceeding 80 chars
7. ID poisoning: `alice` creating `/users/alice/bookmarks/invalid$id!with%badchars`
8. Unverified email write attempt (`email_verified: false`)
9. Invalid enum value: `alice` creating bookmark with `kind: "root_shell"`
10. Immutable field mutation: `alice` updating `createdAt` or `ownerId` on an existing bookmark
11. Oversized payload DoW: `alice` creating audit with `summary` > 1500 chars
12. Unlisted collection write: `alice` writing to `/arbitrary_collection/doc1` (caught by default-deny catch-all)
