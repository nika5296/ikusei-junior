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
