# `nox-chat` — SOURCE MISSING

Status: **SOURCE MISSING** (supersedes the earlier "SOURCE UNVERIFIED" label;
ChatGPT `e0031e4` §8 item 6). Per instruction, the source is **not**
reconstructed by guessing.

## Known facts (external behaviour observation only — NOT a source review; the source is unavailable and has not been reviewed)

- Edge Function `nox-chat` is deployed (v3, ACTIVE, `verify_jwt=false`) on the
  Supabase project; it is one of exactly three deployed functions
  (`freelancer-os`, `ai-bridge`, `nox-chat`).
- Behaviour observed from the deployed endpoint: a BYOK proxy — POST forwards
  a caller-supplied key + base URL to `<base>/chat/completions`; GET fetches
  a UI from a raw GitHub URL on a moving branch. No internal authentication,
  no environment secrets, no DB access observed.
- The source of `nox-chat` exists **nowhere in this repository**
  (`publish/` contains only `freelancer-os` and `ai-bridge` sources). The
  long-standing root cause of the repeated "source missing" findings is
  simply that the deployed source was never committed here.

## Why this matters

Without the source, an SSRF blocklist completeness review (private/reserved
ranges incl. 172.16/12, 100.64/10, IPv6 private forms, DNS-rebinding and
redirect handling) and any authentication change cannot be prepared or
tested. Prior assessment: Medium potential (open proxy), unproven on staging.

## Required from the owner (exact inputs — do not guess)

1. The deployed `nox-chat` source file(s) exactly as deployed (the same file
   that produced v3), committed to this repo (suggested path:
   `publish/nox-chat-function.ts`) — or the repository/path it lives in.
2. The UI source it serves: repository + branch/commit the raw URL points to,
   ideally pinned to a commit SHA instead of a moving branch.
3. Confirmation of intended callers: who is meant to call `nox-chat`, from
   where, and whether any authentication/allowlist is expected.
4. Confirmation of intended outbound policy: allowed upstream hosts/base
   URLs (user-supplied BYOK endpoints vs. a fixed allowlist).
5. Who administers/redeploys `nox-chat`, so future changes are coordinated.

## When the source arrives (planned follow-up, not done now)

- Static review (auth, SSRF surface, error leakage) + local handler tests
  with negative cases (private-range targets, redirects, DNS names resolving
  private) before any hardening proposal.
- Until then: **no redeploy, no secret/permission change, nothing reconstructed.**
