# Verification

Run `pnpm verify` after [development setup](development.md). This preserves the
existing app tests and build, and adds the common repository policy check.
TypeScript is the existing static gate; this migration does not introduce a new lint ruleset.

## CI gates

- **policy** checks repository identity/files, runtime pins, immutable action pins,
  read-only permissions and the production verification entry point.
- **app** runs the source checks and existing app-specific assertions.
- **Runtime security** (the `production` job) builds the real Docker image,
  scans it with checksum-verified Trivy, initializes a disposable PostgreSQL
  service and runs `pnpm test:production`. The alias preserves `test:template`.
- **Dependency audit**, **Dependency review** and GitHub CodeQL remain required.
  Runtime and dependency scans also run daily. Existing additional deployment
  checks remain in their separate workflow where present.

## Production smoke coverage

Production HTTP/static assets, private signup/workspaces, CRM behavior and isolation, seed retries, preserved edits/deletions and container replacement.

The production gate sets `NEANDER_TEMPLATE_BROWSER_TESTS=1` and installs Chromium.
A local browser pass requires Chromium installed
with `pnpm exec playwright install --with-deps chromium`. It runs the rendered
record editor regression against the same built container: repeated refresh keeps one
set of controls, opening an editor uses current values, cancelled drafts stay
cancelled, stale saves preserve the draft and expose latest saved values for an
explicit retry, and keyboard tabs/stage changes and phone validation persist.
It also checks long account identities inside the sidebar at 1440px and 1024px,
and forward/reverse Tab containment in workspace search and nested record editors.
The browser uses a fresh profile and fictional records in the explicit disposable
database; it never uses an authenticated personal browser profile.

For local production verification, set that flag and run `pnpm test:production`
with the usual image/database/origin variables below. An installed Chrome can be
selected with `PLAYWRIGHT_CHANNEL=chrome`. Optional
`NEANDER_TEMPLATE_UI_EVIDENCE=/absolute/ignored/path` saves fictional screenshots
and a JSON result. Private template callers without the flag retain the existing
API/HTTP verification path; this focused browser suite does not claim complete UI
or reference-product parity.

CI supplies only fictional credentials and an isolated local PostgreSQL service.
`DATABASE_URL` and `NEANDER_TEMPLATE_TEST_DATABASE_URL` must identify the same
explicitly disposable database. Build the image and apply the existing recipe's
migration/seed commands before invoking the smoke suite. `.github/workflows/check.yml`
is the executable setup reference; test credentials there are CI fixtures.
The suite starts/stops its own local app container and writes synthetic records.
Never copy these commands onto an existing customer database.

Passing this CI establishes the assertions in the existing suites, not complete
product acceptance, physical-device/mobile coverage, managed Neon/Cloud Run
deployment, real email delivery or the desktop Neander Publish path. Keep the
README's product-specific limitations. Add regression tests for behavior changes;
do not replace real app checks with boilerplate-only assertions.

## Follow-up rules

`DATABASE_URL=<disposable PostgreSQL URL> pnpm exec tsx scripts/check-followups.ts` exercises persisted rules/tasks/history, role and tenant boundaries, replay/re-entry, notices, timezone dates, conflicts, downgraded assignees, a real PostgreSQL task-insert failure with atomic rollback, correction/retry and disabling. The production verifier invokes it with sample initialization disabled. It installs/removes a uniquely named fault trigger only in the explicitly disposable database.

`DATABASE_URL=<disposable PostgreSQL URL> pnpm exec tsx scripts/check-business-views.ts` verifies typed AND filters, persisted columns/order/membership, zero/false/null, currency/foreign-field/type errors, stale saves, private list grants, archived-field unavailability and explicit correction. Production verification runs this suite with fictional workspaces.

## Private email capture

`DATABASE_URL=<disposable PostgreSQL URL> pnpm exec tsx scripts/check-mail.ts` uses a locally controlled HTTP OAuth/Gmail provider with the production Google OAuth library. It verifies PKCE/code/refresh, session/expiry/replay/denial/mismatch, explicit label opt-in, encrypted private persistence, pagination/rate-limit retry/dedup/reconciliation, identity/tenant/role boundaries and disconnect races/deletion without a key. It supplies fictional configuration only for this process. Production verification invokes it; no live Gmail credentials are required. See [configuration and limits](email-capture.md).

The production browser pass also runs `scripts/check-selected-features-ui.ts`: keyboard rule/stage transitions, stale rule/view drafts and recovery, typed AND filters/columns after reload,375px editing and the unconfigured capture boundary. Against an explicitly controlled-provider built app it additionally exercises consent, label selection, separate opt-in, paginated private capture, persistence/record links and deletion. Evidence output shares `NEANDER_TEMPLATE_UI_EVIDENCE`. A configured UI test refuses to use a real provider.

## Native company launch and upgrades

The production verifier starts its own official Firebase Auth emulator and fictional native-SES HTTP inbox, using dynamic ports and a demo project; no live accounts/credentials. Native-provider fixture setup runs outside blocking child checks so email requests can complete. Existing CRM suites set up identities through the emulator and real invitation APIs, then retain their original domain assertions. All twelve PostgreSQL suites and a populated historical0–14→15 migration regression run in the existing production gate. The upgrade database is uniquely named, explicitly empty and dropped after testing; only this disposable CI database requires CREATEDB.

`check-company-onboarding.ts` verifies empty workspace/company/contact, private scopes, hashed invitations, email payload, Admin/Member/Viewer, concurrent/replayed acceptance, rotation/revoke/expiry, unverified/disabled/revoked identity, native configuration failure and uncertain send. `check-company-entry-ui.ts` exercises real browser normal entry through verified first admin and a separate375px colleague, invitation email fixture, shared note/reload and shared-control import/DOM evidence. It records raw videos and reviewed frames only to an explicitly selected ignored evidence directory. Official emulator OOB email actions are disclosed, not real inbox delivery.

Current production dependencies pin a patched grpc-js transitive version for the Firebase SDK; scans remain required. Local fixture verification does not pass actual managed-preview acceptance or optional live Gmail.

## Native account email

Verification/resend and password recovery use the provisioned
`NEANDER_AUTH_ACCOUNT_LINK_URL` workload identity service. Folio requests only
`verify` or `reset` for its own managed tenant; it does not call Firebase Admin
link generation, modify tenant settings or use an alternate sender. The server
renders matching HTML/plain text with the invitation layout and sends once via
native SES. A send acknowledgement does not prove inbox delivery. An uncertain
send is not automatically retried. Reset responses remain generic, and hashed
recipient/project limits persist in PostgreSQL (migration0016). No code or
password is stored in that table or returned by Folio APIs.

The normal `/auth/action` page requires an explicit verification/reset action;
GET does not redeem a link. Google enforces expiry, tenant scope and one-time
redemption. The action establishes no workspace or Folio session. A subsequent
verified sign-in and explicit invitation acceptance still enforce membership.

`scripts/check-account-email.ts` exercises the real route, SDK and sender with
an official Auth emulator behind a narrow account-code/metadata fixture.
Direct `sendOobCode` calls through that fixture are denied. It covers replay,
wrong-tenant and origin denial, recipient derivation, throttling/recovery,
missing configuration, provider denial and uncertain delivery without retries.
The company-entry browser suite redeems the received Folio email on the actual
action screen. Email quality checks render invitation, verification and reset
payloads at640px and375px, with long/Unicode content, images disabled, keyboard
and axe. These controlled providers are not evidence of hosted receipt.

The self-contained `.neander/certify.mjs` now uses the runner's existing scoped
disposable inbox to receive and redeem a native verification message, establish
a Folio session and persist/read a first company and note. It no longer invokes
the retired password/register route. Full colleague/roles/restart acceptance is
separately required by Clone Lab; this single-actor probe does not replace it.
