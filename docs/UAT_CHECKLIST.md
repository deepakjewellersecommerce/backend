# Phase 0–8 End-to-End UAT Checklist

Record build/commit, environment, tester, date, evidence link, and Pass/Fail for every scenario. Use staging data and approved test credentials; never use real customer KYC documents.

## Access, identity, and permissions (Phases 0–1)

- [ ] Public admin signup is unavailable; missing, deleted, disabled, expired, and stale-token admins receive 401.
- [ ] Admin routes have a catalog permission or explicit super-admin gate; unknown permission keys fail boot validation.
- [ ] Create a zero-permission admin: protected route returns 403; unauthenticated request returns 401; super-admin bypass works.
- [ ] Role/employee changes are audited and take effect on the next request; last active super-admin cannot be disabled/demoted.
- [ ] Role TOTP requirement, setup, one-time recovery code, reset, idle timeout, and token-version revocation work.
- [ ] Gold-only user cannot access silver zone; location scope and assigned locations constrain reads/writes.
- [ ] Rate limits are configurable and auth endpoints remain stricter; verify observable 429 behavior.

## Warehouse and hardware (Phases 2–3)

- [ ] Create box 14 and product with `boxNumber: 14`; SKU contains `BOX14`, initial balance is there, and box scan finds it.
- [ ] Receive, transfer, sell, adjust, reverse, and reconcile stock; every balance change has a matching immutable movement and variant stock stays correct.
- [ ] Validate capacity/position/metal scope, box-number collision handling, and legacy migration reconciliation with zero unexplained rows.
- [ ] Manual weights fail with `SCALE_REQUIRED` when mandatory; valid signed stable capture succeeds once; stale/unsigned/replayed/wrong-device capture fails.
- [ ] Offline/degraded device blocks weight writes; scale, RFID, and counter-pad diagnostic runs persist without movements; break-glass override is reasoned and audited.

## Pricing and custody (Phases 4–6)

- [ ] Exercise dynamic, weight-band, and fixed-MRP pricing; overlap/invalid bands fail and preview matches saved result.
- [ ] Confirm unconfirmed defaults remain visible; hot-swap scope precedence, tolerance outcomes, and locked sibling rejection work.
- [ ] Unconfigured gate-pass SLA blocks issue; configured pass follows approvals, reminders/escalations, return/close, and cancellation of future reminders.
- [ ] Internal transfer/adjustment requires distinct maker/authorizer/receiver approvals; counter sale does not.
- [ ] Draft lifecycle logs without blocking; published lifecycle rejects invalid transitions.
- [ ] Full scan seals a clean open box; sealed fast-pass validates seal/hash/watermark; mismatch locks; movement is blocked; two-person resolution unlocks and records evidence.
- [ ] Pouch quantity/weight change requires scale reweigh; split/merge conserves quantity and weight.

## GST and KYC (Phases 7–8)

- [ ] Intra-state invoice has CGST/SGST; inter-state has IGST; invoice lines include jewellery fields and sequence remains unique/consecutive.
- [ ] Template edits do not alter issued invoice; cancellation preserves number; stub e-invoice is visibly non-government and duplicate submission is idempotent.
- [ ] GST settings never return plaintext credentials; failures can be retried without duplicate invoice/submission.
- [ ] KYC document/file data is encrypted at rest; list masks document number and file URLs; reveal is short-lived and logged.
- [ ] Legal hold prevents purge; unconfigured policy is report-only; dry-run and approved execution reconcile and store receipts.

## Release evidence and sign-off

- [ ] Run the full backend test suite and record the result.
- [ ] Rehearse migrations on a production-like copy; attach reconciliation report with zero unexplained differences.
- [ ] Review monitoring for locked boxes, overdue passes, failed e-invoices, offline devices, and purge backlog.
- [ ] Operations, warehouse, finance/compliance, and security owners sign off; unresolved client dependency gates are documented before production enablement.
