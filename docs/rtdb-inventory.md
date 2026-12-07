# RTDB inventory — Golden Goose v3 cut-over preparation

This inventory is a code-path inventory for the current application. It is not a cut-over approval and no RTDB data is copied or deleted by this branch.

| RTDB path / access family | Read / write | Caller | Kind | Realtime | Proposed target | Risk / visibility |
|---|---|---|---|---|---|---|
| `commerce/commissions/golden_goose_<clickId>` | Historical read/write existed; new GG callback write removed in Phase 3 | Legacy commission readers / prior GG callback | Golden Goose earnings | No | D1 `gg_clicks` | Old RTDB records remain untouched and are not payable under D10. |
| `supportTickets/<ticketKey>` | Read/write | `src/integrations/firebase/support.ts`, AdminSupportInbox | Support ticket master | Yes | D1 `support_tickets` after owner flip | Existing tickets remain in RTDB; D1 starts empty. |
| `userSupportTickets/<uid>/<ticketKey>` | Read/write | support client and user ticket view | User ticket mirror | Yes | D1 `support_tickets` filtered by user | Existing user mirrors are not imported. |
| `supportTickets/<ticketKey>/replies` and mirrored replies | Read/write | support service / admin inbox | Support replies | Yes | D1 `support_replies` | Existing reply notifications still depend on legacy paths until separately migrated. |
| `commerce/*` creator/offer metadata | Read/write varies | `xseries-service-account` and commerce routes | Commerce metadata | Mixed | Keep current owner/path until separately inventoried | Not all commerce data is Golden Goose earnings. |
| Firebase Auth / profile and creator channel lookups | Read | session/auth and creator UI | Identity/profile | Mixed | No automatic migration in this scope | Keep authentication/profile sources unchanged. |

## Server access points to audit during owner review

- `src/server/golden-goose-controller.ts`: imports `queryRtdb` and `getLocalStore` for non-GG legacy operations; D10 removes the `golden_goose_*` commission upsert.
- `src/server/xseries-service-account.ts`: service-account RTDB REST helper used by server routes.
- `src/integrations/firebase/support.ts`: client-side support ticket master and user mirror reads/writes.
- `src/components/admin/AdminSupportInbox.tsx`: subscribes to the existing support-ticket adapter.
- Firebase client integrations under `src/integrations/firebase/*`: retain non-GG product data and auth/profile behavior.

## Cut-over guardrails

- `XORATV_EARNINGS_STORE` and `XORATV_SUPPORT_STORE` remain `rtdb` by default in this branch.
- D1 support tables and adapter are additive and start empty. No backfill, dual-write, archive, or deletion is performed.
- Owner must reconcile D1 counts and explicitly flip each setting after remote migrations and review.
- Reply notifications are not migrated in this phase; preserve the existing RTDB notification path until a separate notification migration is approved.
