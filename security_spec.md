# Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Test Ownership Invariant**: A `Test` document at `/tests/{testId}` can only be created, updated, or deleted by an authenticated user whose `request.auth.uid` matches `creatorUid` (or a verified Super Admin).
2. **Test Listing Privacy Invariant**: Listing `/tests` is strictly restricted to authenticated instructors querying their own tests (`resource.data.creatorUid == request.auth.uid`) or verified Super Admin (`isAdmin()`). Blanket listing of all tests is forbidden.
3. **Student Link Access Invariant**: Single-document `get` on `/tests/{testId}` is allowed with `isValidId(testId)` so students taking the test can load the test via its ID/slug without signing in.
4. **Single-Attempt Submission Invariant**: A `TestSubmission` document at `/tests/{testId}/submissions/{submissionId}` can only be created if the parent test `/tests/{testId}` exists (`exists(/databases/$(database)/documents/tests/$(testId))`) and does not already exist (`allow create` only for students; `allow update` strictly blocked except for `isAdmin()`).
5. **Submission Report Privacy Invariant**: Listing `/tests/{testId}/submissions` or deleting a submission is strictly restricted to the authenticated owner of the parent test (`get(/databases/$(database)/documents/tests/$(testId)).data.creatorUid == request.auth.uid`) or `isAdmin()`.
6. **Live Session Telemetry Invariant**: A `LiveSession` document at `/tests/{testId}/liveSessions/{sessionId}` can be created/updated for an active student participant only while the parent test exists; listing all active sessions or deleting sessions is strictly restricted to the authenticated parent test owner or `isAdmin()`.
7. **User Profile PII Isolation Invariant**: A `UserProfile` document at `/users/{userId}` contains PII (`email`). Single-document `get`, `create`, and `update` are restricted to the owner (`request.auth.uid == userId`) or `isAdmin()`. Blanket `list` or `delete` on `/users` is restricted strictly to `isAdmin()`. Non-admin users cannot self-assign `role: "admin"` on create or modify `role` on update.
8. **Activity Log Integrity Invariant**: Reading/listing `/activities/{activityId}` is restricted to `isAdmin()` (or `actorUid == request.auth.uid` for single-owner queries); updating is forbidden (`allow update: if false`); deleting is `isAdmin()` only.

## 2. The "Dirty Dozen" Payloads
1. **Unauthenticated Test Creation**: Attempting to create `/tests/physics-101` with `auth == null` -> `PERMISSION_DENIED`.
2. **Spoofed `creatorUid` on Test Creation**: Authenticated user `uid_A` creates `/tests/physics-101` with `creatorUid: "uid_B"` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection on Test**: Adding `{ "isVerifiedAdmin": true }` to `/tests/physics-101` -> `PERMISSION_DENIED` via `hasOnly()`.
4. **Blanket Test Listing by Stranger**: Authenticated user `uid_B` attempts `list` on `/tests` without filtering `creatorUid == "uid_B"` -> `PERMISSION_DENIED`.
5. **Unauthorized Test Deletion**: User `uid_B` attempts to delete `/tests/physics-101` owned by `uid_A` -> `PERMISSION_DENIED`.
6. **Immutable `creatorUid` Tampering on Update**: Owner `uid_A` attempts to update `creatorUid` to `uid_B` -> `PERMISSION_DENIED`.
7. **Orphaned Submission / LiveSession Creation**: Creating `/tests/nonexistent-test/submissions/sub_1` or `/tests/nonexistent-test/liveSessions/sess_1` where parent test does not exist -> `PERMISSION_DENIED`.
8. **Submission Score Tampering (Update)**: Student or teacher attempts to `update` `/tests/physics-101/submissions/sub_1` after creation -> `PERMISSION_DENIED`.
9. **Unauthorized Submission or LiveSession Listing**: Unauthenticated user or non-owner `uid_B` attempts to `list` `/tests/physics-101/submissions` or `/tests/physics-101/liveSessions` -> `PERMISSION_DENIED`.
10. **Self-Assigned Admin Escalation & PII Scraping**: User `uid_B` creates `/users/uid_B` with `{ "role": "admin" }`, or attempts `get` on `/users/uid_A` -> `PERMISSION_DENIED`.
11. **Unverified Admin Email Spoof Attack**: User with `email: "byabdullahkhan@gmail.com"` and `email_verified: false` attempts admin `list` on `/users` or `/activities` -> `PERMISSION_DENIED`.
12. **Oversized String / Invalid Path ID Poisoning**: Creating any document with special characters or >128 chars in path IDs or >max string length -> `PERMISSION_DENIED`.
