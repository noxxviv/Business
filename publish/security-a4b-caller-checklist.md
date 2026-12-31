# A4b — External Caller Integration Checklist (`lookup_invite` → `lookup_invite_public`)

Status: **PROPOSAL ONLY — not applied, not deployed.** Prepared per ChatGPT
review `e0031e4` §8 item 5. The consuming notes app is external to this
repository; nothing in this repo calls `lookup_invite`/`invites` (verified by
grep over `site/` and `publish/`). Every item below marked UNVERIFIED must be
confirmed against the real caller before any live step.

## What exists today (live, read-only evidence)

- Live `public.lookup_invite(text)` (SECURITY DEFINER, owned by `postgres`) is
  executable by `anon` (explicit grant, no PUBLIC entry) and returns
  `(id, owner_id, display_name, email)` for a valid, unused, unexpired invite
  hash; nothing otherwise.
- `public.invites` table carries all-8-privileges grants to `anon`/
  `authenticated`/`postgres`/`service_role` (A1-pattern excess) behind a single
  `invites_owner_rw` authenticated policy — a **separate future batch**, not
  part of A4b.

## Proposal (prepared, unapplied)

`publish/security-a4b-lookup-invite-proposal.sql` additively creates
`lookup_invite_public(text)` returning only `(display_name, expires_at)`, with
EXECUTE for `anon`/`authenticated`/`service_role` and no PUBLIC entry. It does
not alter `lookup_invite` or its ACL. Synthetic tests: 7/7
(`publish/security-a4b-lookup-invite.test.mjs`).

## Caller integration checklist (owner / external app)

Preconditions — before any live change:
- [ ] UNVERIFIED: Identify the exact caller code path (app, repo, file) that
      invokes `lookup_invite`, and who administers it.
- [ ] UNVERIFIED: Confirm invite token generation lives caller-side; record
      token entropy/length/charset and storage form (hash algorithm) — must be
      confirmed in the caller, not assumed.
- [ ] UNVERIFIED: Confirm expiry window and single-use enforcement expectations
      match the function body (both already enforced server-side).
- [ ] Confirm the caller can tolerate the minimized response (no `id`,
      `owner_id`, `email`); adapt UI/flow that displayed those fields.
- [ ] Confirm no other consumer (admin tooling, scripts) reads the extra
      columns from `lookup_invite`.

Migration sequence (only after the above + separate explicit approval):
1. Apply the additive proposal (single transaction, pre-apply mismatch check).
2. Repoint the caller to `lookup_invite_public` with the minimized columns;
   deploy caller first or behind a flag so both functions coexist safely.
3. Observe call/error rates on the new function for an agreed window.
4. Phase 2 (separate approval): revoke `anon` EXECUTE on legacy
   `lookup_invite` (or drop it) once zero legacy calls are observed.
5. Rollback at any point before step 4: repoint caller to `lookup_invite`
   (still untouched); after step 4, rollback requires re-grant — plan it
   before executing.

Throttling (UNVERIFIED gap):
- [ ] The caller currently has no proven rate limit on invite-token attempts.
      Decide where throttling lives (caller-side, gateway, or a future
      attempt-counter design) before exposing the minimized function more
      widely; token-guessing resistance depends on entropy + throttling.

Explicitly out of scope for A4b:
- Tightening `invites` table grants (separate A1-pattern batch).
- Any change to `lookup_invite` body or ACL in phase 1.
- Live application of any kind without separate explicit owner approval.
