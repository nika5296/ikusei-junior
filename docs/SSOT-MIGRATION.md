# Production SSOT migration — safety gate

- Preserve the existing spreadsheet, bound script project, deployment ID, parent portal routes, student IDs, view tokens, and all issued URL mappings.
- Never run initializers, URL/token regeneration, or full form-log reconstruction against production during migration.
- Save a private dated copy of the spreadsheet immediately before cutover, plus an exact export of the live Apps Script source, triggers, and deployment/version metadata. Never commit student data, tokens, or private snapshots to this repository.
- Compare master, issued URL mappings, form answers, logs, and balances by student ID before/after; distinguish new form submissions from code-induced changes. Investigate all unexpected differences. Do not release until zero unexpected balance differences.
- Preserve any production-only sibling-sharing behavior. Compare the cumulative ledger with effective balances shown by the roster and parent portal; do not replace these with monthly absence minus makeup. If the live code is not fully captured or any sibling allocation is unexplained, stop deployment.
- Email alerts retired; retain notification history and error diagnostics.
- Run syntax and regression checks; then test the full form → ledger → roster / pink-cell / parent view path in an isolated copy. No test form submissions in production.
- On failure, roll back code/version and restore only verified affected data, retaining legitimate new submissions.
- After deployment, register only the intended triggers and verify their execution. The GAS deployment URL must not change.

## Operator menu

Expose only manual sync, open new enrollment, open member changes, sync status, and administrator-only-in-intent trigger registration (confirmation required; not an access-control boundary). Do not expose reset, token regeneration, bulk URL rewrite, full log rebuild, or destructive roster recreation. The manual sync entry must invoke the same production-validated sync pipeline including sibling sharing and pending form recovery; do not deploy this branch before those are integrated. Keep maintenance helpers in source until their callers are audited. Existing operation panel is not created or changed by this menu migration.

## Authenticated production source export

On the existing Windows/Cursor checkout, install the official clasp CLI if absent and authorize it locally using the correct Google account. Use clasp 3.x commands (check `clasp --version`). The repository's .clasp.json points at the inspected production project. Run:

```powershell
npm install -g @google/clasp
clasp login
node tools/pull-production.cjs
````

The script pulls into a newly created directory outside the repository, records deployment/version inventory and file SHA-256 hashes, and requires the production sibling module. It never changes GAS. Do not copy credentials, private snapshots or unsanitized production code into the public repository. Capture triggers from the production project UI separately. Review exact live source against the branch, integrate the production-only functions and preserve effective balance semantics before any push. A local authorization is required; do not share OAuth tokens in chat. Do not execute `clasp push` from the current unmerged fix branch.

After staging tests and the documented migration safety gate, use `clasp show-file-status`, `clasp push`, `clasp create-version "SSOT migration"`, and `clasp create-deployment --deploymentId EXISTING_DEPLOYMENT_ID --versionNumber NEW_VERSION` from the verified integrated checkout. Never create a replacement public deployment ID. Verify trigger behavior and existing URL responses afterward.
