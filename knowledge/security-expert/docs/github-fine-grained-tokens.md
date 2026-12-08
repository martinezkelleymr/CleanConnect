# GitHub fine-grained personal access tokens

Sources:
- https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
- https://docs.github.com/en/code-security/getting-started/best-practices-for-preventing-data-leaks-in-your-organization

- Fine-grained tokens are limited to **one owner** and to **selected repositories**, with granular permissions; GitHub recommends them over classic tokens.
- For the console: Repository access → *Only select repositories* → CleanConnect; Permissions → **Contents: Read and write** (Metadata: Read is added automatically). Nothing else: **no Workflows** (would allow editing `.github/workflows`), no Administration, no Secrets, no Actions.
- Always set an **expiration**; GitHub emails before expiry. Organization owners can require approval and can set a maximum lifetime.
- Treat the token like a password: store it only in a secret store (Netlify env var, Functions scope), never in code or logs; GitHub secret scanning may revoke leaked tokens.
- Writes to `main` are subject to branch protection/rulesets; with the decision to commit straight to main (D2), protection must allow this token's commits, so the human Approve step and the path deny-list are the controls.
