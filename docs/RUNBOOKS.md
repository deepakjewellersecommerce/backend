# Operations Runbooks

These procedures assume an authenticated operator and a recorded incident/change ticket. Preserve audit records and capture timestamps in UTC.

## 1. Scale or hardware device offline/degraded

1. Stop weight-bearing receipts, catalog edits, audits, pouch reweighs, and dispatch reconciliation on the affected workstation. Do not enter a manual weight while `hardware.scaleMandatory` is enabled.
2. In **Hardware Diagnostics**, check device status, last heartbeat, location assignment, calibration due date, and recent `DeviceTestRun` errors. Check bridge health and physical USB/RS232/network connections.
3. Reconnect/restart the bridge and run the non-destructive scale accuracy test with a certified test weight. Run RFID/pad diagnostics separately as needed.
4. If tests pass, confirm `ONLINE`, capture a fresh signed stable reading, and resume. If they fail, leave the device `DEGRADED`/`OFFLINE`, label it unavailable, and route work to a registered healthy device at an authorized station.
5. If no registered device is available, escalate to the hardware lead. A super-admin break-glass manual capture is permitted only when enabled, with a reason; verify the override is flagged and audited. Never reuse captures.
6. Record incident, device/serial, test results, calibration action, downtime, and the operator who restored service. Alert operations if outage affects a shift.

## 2. Audit-locked box: two-person resolution

1. Keep the box locked. Receipts, transfers, sales, adjustments, and gate-pass issue from it must remain blocked.
2. Open the latest `BoxAudit` and compare expected/scanned tags, missing/ghost/wrong-box lists, weights, seal/EPC hash, and movement watermark. Preserve the original evidence.
3. An audit manager investigates and records a correction plan and reason. A second, distinct super-admin reviews the evidence and approves the resolution; the maker cannot serve as both approvers.
4. Perform any approved correction through the normal movement/adjustment flow, with scale capture where required. Do not edit balances or tags directly.
5. Use the two-person unlock workflow with both identities, reason, and audit reference. Verify the audit log and box state, then rescan/reseal as required before ordinary movement resumes.
6. If discrepancy remains unexplained, leave the box locked and escalate to the warehouse/security lead.

## 3. Failed GST e-invoice / IRN retry

1. Open the invoice and its `EInvoiceSubmission`; confirm the local invoice is valid and unchanged. Record provider, environment, attempt count, idempotency key, and sanitized error.
2. Check GST settings connection test, credential expiry, GSTIN/environment, provider health, and submission status. Never copy secrets into tickets or logs.
3. For a timeout/unknown response, query provider status using the existing reference before retrying. Retry the existing submission/idempotency key; do not create a second invoice or invent an IRN.
4. Use the supported retry action/backoff schedule (1, 5, 15, 60 minutes; maximum five attempts). If exhausted, escalate to finance/GST integration support and retain the local invoice as issued with submission status failed.
5. On success, verify provider returned IRN/acknowledgement/QR and that the invoice shows the provider status. Stub values must remain clearly marked non-government.

## 4. KYC retention policy and purge execution

1. A super-admin and compliance owner confirm the legally approved retention period, grace period, purge mode, approval requirement, and effective date. Until then, keep policy unconfigured; the job is report-only.
2. Review legal holds and the purge candidate report. Resolve customer/legal exceptions before approval. Legal hold always excludes a document.
3. Run a dry-run and save its count and report. Obtain the required second-person approval and compare the final candidate set immediately before execution.
4. Execute the purge through the supported job/action. Never delete KYC records or stored files manually. Verify encrypted payloads/files are removed and purge receipts identify the policy/version and count.
5. Reconcile execution count to the approved dry-run, investigate differences, and retain receipts/access logs according to policy. Escalate key/storage failures; do not claim purge success until storage deletion is confirmed.

## 5. Emergency super-admin recovery

1. Open a security incident and verify the requester through the organization's out-of-band identity process. Preserve current audit logs and database backup state.
2. The last active super-admin guard must remain enabled: do not disable or demote the only active super-admin. Restore access to that account or use the approved break-glass administrator procedure.
3. For lost TOTP, use a one-time recovery code where available. Otherwise an already-authorized super-admin performs the audited TOTP reset. A database-level recovery requires two authorized custodians, a reviewed change, and an incident record.
4. After restoring access, rotate the affected password/credentials, bump the recovered admin's `tokenVersion` to revoke outstanding JWTs, revoke active sessions, and confirm a fresh login/MFA flow.
5. Verify at least two active super-admins exist, review recent employee/role/session changes, and close the incident only after audit evidence is attached.
