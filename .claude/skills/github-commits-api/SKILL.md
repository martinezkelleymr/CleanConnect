---
name: github-commits-api
description: "Commit approved Agent Console proposals to GitHub main from a Netlify Function with a fine-grained PAT, using the Git Data API (atomic multi-file commits) or the Contents API. Use for anything that writes to the repository."
---

# GitHub commits from Netlify Functions

## Token (decision D4)
A fine-grained PAT: **only this repository**, Contents **Read and write**, Metadata Read, **no Workflows**, ≤ 90-day expiry. Stored as the Functions-scoped env var `GITHUB_TOKEN`. Send these headers: `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2026-03-10`.

## Atomic commit to `main` (decision D2: straight to main)
1. `GET /repos/{o}/{r}/git/ref/heads/main` → `headSha`.
2. **Stale-base check:** for each path in the proposal, compare its blob SHA at `headSha` with the one recorded at proposal time. If any differ, return `409 stale_proposal`.
3. **Path check again:** run the allow/deny validator on every path (see llm-safety).
4. `GET /repos/{o}/{r}/git/commits/{headSha}` → `tree.sha`.
5. `POST /repos/{o}/{r}/git/trees` with `base_tree` and entries `{path, mode:"100644", type:"blob", content}`. For a delete, send `sha: null`.
6. `POST /repos/{o}/{r}/git/commits` `{message, tree, parents:[headSha]}`.
7. `PATCH /repos/{o}/{r}/git/refs/heads/main` `{sha, force:false}`. If it fails (main moved), retry from step 1 at most once, then 409.
8. Mark the proposal `committed` (strong consistency; only once), write the audit log, and return the commit URL.

- Single-file alternative: `PUT /repos/{o}/{r}/contents/{path}` with base64 `content` and the current `sha`.
- Commit message: the proposal summary, then the trailer `Approved-via: CleanConnect Agent Console (proposal <id>)`.
- The push to `main` triggers Netlify continuous deployment. A build hook is the fallback.
- Handle `401/403` (token expired or lacking scope; the UI tells the human to renew it), `404` (repository or path), `409/422` (conflict), and `429` / secondary rate limits (back off).
- Read `github-authentication-token-expiration` from response headers when present; warn 14 days before expiry.
