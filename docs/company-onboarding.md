# Company onboarding and managed runtime

From `/`, a company admin creates a native email/password account, verifies its email, and creates a named empty workspace. Fictional examples require explicit opt-in. Add the first company and linked person, then invite a colleague from Members & settings. A colleague signs in/verifies the invited email and explicitly accepts; they do not create another workspace. Admin manages membership/invites, Member writes ordinary shared CRM data, Viewer reads only. Keep at least one Admin. Existing list grants remain separate. Mail metadata/body never becomes company-shared through an invitation.

## Native services

`.neander/compose.yaml` declares `auth` and `email` for `web`, the existing provisioned Neon database, and `FOLIO_APP_URL` bound to the public origin. Neander supplies the Identity Platform project/tenant/public SDK config and native SES region/sender/configuration set plus scoped runtime credentials. SDKs use the platform default credential chain. Do not create cloud resources, add service-account keys, SMTP, password auth or a standalone hosting fallback. Missing native configuration produces a visible unavailable state. Native identity is not the Neander project owner and does not itself confer a company role.

The server accepts only verified tenant ID tokens with recent native authentication. It creates a random hash-only database session and rechecks provider disablement, email and auth-time revocation on access. Legacy password hashes are never accepted; the migration invalidates old sessions. A verified matching email may bind an unbound legacy profile once, preserving its internal ID, CRM roles and personal mail ownership. An already-bound different UID is refused. Later verified changes by the same native UID preserve its profile; collisions with another email/profile do not merge accounts. Password reset/verification uses native SDK email actions.

## Invitations

Opaque tokens are hashed, email/workspace/role bound and expire after seven days. GET preview grants no membership. POST acceptance requires the verified invited identity and atomically locks the invite before inserting membership; replay returns the existing membership without changing a later role. Existing members use role changes, not invitations. Resend rotates the token; revoke invalidates it. Expiry, wrong email, revoked/old links and non-Admin writes are explicit errors. Pending invitations do not grant private mailbox authority.

The app persists invitation intent before one native SESv2 send attempt. A MessageId means provider acceptance, not delivery. Errors/timeouts remain unconfirmed; the user can copy the valid link, intentionally resend a replacement or revoke. There is no automatic retry of uncertain writes, worker or delivery-success fabrication. Concurrent rotation does not return an old link as current.

Invitations include matching UTF-8 plain text and conservative inline HTML with Folio branding, workspace/role context, a review action, fallback URL and the existing expiry/privacy notice. User-supplied names and addresses are escaped. The existing text, sender, recipient, provider and single-attempt behavior are preserved. `scripts/check-email-quality.ts` captures the actual SES SDK payload through the fictional protocol inbox and checks long/Unicode content, 640px/375px layouts, images disabled, keyboard focus, touch targets and accessibility. This is browser presentation evidence, not live delivery or email-client certification. Firebase-managed verification/resend/password-reset messages require separate inspection of the actual native provider templates; invitation tests do not qualify those messages.

## Local and actual-provider evidence

`pnpm dev:fixtures` uses the official Firebase Auth emulator and a fictional native-SES HTTP inbox, with disposable PostgreSQL. It prints email-action/inbox locations. These are controlled fixtures, not actual managed services or deliverability. Runtime fixture endpoints are explicit, restricted to loopback development origins and demo identity projects. Optional Gmail consent/configuration remains separate; see [email capture](email-capture.md).

`pnpm test:production` starts isolated native-provider fixtures and the real built container. `scripts/check-company-onboarding.ts` covers invite/identity/provider/role outcomes; `check-onboarding-upgrade.ts` builds historical migrations0–14 in an explicitly empty disposable database, migrates to15 and verifies rows/identity/session behavior. Browser qualification separately runs `check-company-entry-ui.ts` from normal `/` through both actors, note/reopen and measured375px keyboard use, recording fictional walkthrough evidence.

Local fixtures, actual Neander managed preview, a running deployment and catalog publication are separate acceptance stages. No local test should inject a published database or cloud credentials to hide unavailable preview preparation.
