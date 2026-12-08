# GitHub REST: file contents, Git Data API commits, fine-grained tokens

Sources:
- https://docs.github.com/en/rest/repos/contents
- https://docs.github.com/en/rest/git/refs
- https://docs.github.com/en/rest/git/commits
- https://docs.github.com/en/rest/git/trees
- https://docs.github.com/en/rest/git/blobs
- https://docs.github.com/en/rest/about-the-rest-api/api-versions
- https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens

## Common request headers
`Authorization: Bearer <fine-grained PAT>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2026-03-10` (send an explicit version; the default is older), and a `User-Agent`.

## Contents API (one file per commit)
- `GET /repos/{owner}/{repo}/contents/{path}?ref=main` → `{ type, sha, content (base64), encoding }`. Files up to 1 MB come inline; up to 100 MB use the raw media type.
- `PUT /repos/{owner}/{repo}/contents/{path}` body `{ message, content: <base64>, sha (required when updating), branch }` → 200 updated / 201 created / 409 conflict / 422.
- `DELETE` same path with `{ message, sha, branch }`.
- Each call is its own commit and **concurrent PUTs to the same branch conflict**; don't use it for multi-file changes.

## Git Data API (atomic multi-file commit), used by Approve
1. `GET /repos/{o}/{r}/git/ref/heads/main` → `object.sha` (= parent commit).
2. `GET /repos/{o}/{r}/git/commits/{parent}` → `tree.sha` (= base tree).
3. `POST /repos/{o}/{r}/git/trees` `{ base_tree, tree: [{ path, mode: "100644", type: "blob", content }] }`; to delete a file set `sha: null` and omit `content`. (Large/binary files: create blobs first with `POST /git/blobs`.)
4. `POST /repos/{o}/{r}/git/commits` `{ message, tree: <new tree sha>, parents: [parent] }`.
5. `PATCH /repos/{o}/{r}/git/refs/heads/main` `{ sha: <new commit>, force: false }`. If main moved, GitHub returns **422 (not a fast-forward)**: re-read and retry or ask the user.

## Fine-grained personal access token
- Scope to **only the CleanConnect repository**; permissions: **Contents: Read and write** (Metadata read is automatic). Do **not** grant Workflows, Administration, Secrets or Actions.
- Set an expiration (max 366 days unless the org allows none); store in Netlify env var `GITHUB_TOKEN` with Functions scope; rotate before expiry.
- Organizations can require approval of fine-grained tokens. Rate limit: 5,000 requests/hour for a user token.
