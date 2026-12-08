# IntentOS

IntentOS is an intent-native business workspace for **SNH-WD-05 · WebIntentOS: Intent-Based Web Navigation**. Interpret a goal, build an executable plan, validate access, run registered actions, independently verify writes, and retain an auditable history. [Official Web Development problem statement](https://snh.hiringspectov.com/tracks/web-dev/)

## Connect the existing Supabase project

1. In the project's **SQL Editor**, start a new query for each migration below. Paste the entire file, select **Run**, and wait for success before opening the next query. Run them in order once on a fresh workspace. The migrations create tables, access policies, and transactional execution functions.
   - [202612070001_workspace.sql](supabase/migrations/202612070001_workspace.sql)
   - [202612070002_execution.sql](supabase/migrations/202612070002_execution.sql)
   - [202612070003_approval_cancellation.sql](supabase/migrations/202612070003_approval_cancellation.sql)
   - [202612080004_demo_workspaces.sql](supabase/migrations/202612080004_demo_workspaces.sql)
   - [202612080005_demo_access_requests.sql](supabase/migrations/202612080005_demo_access_requests.sql)
2. Optional synthetic data for the shared workspace. Execute [seed.synthetic.sql](supabase/seed.synthetic.sql) in a separate query. The seed uses reserved `DEMO-` IDs and `example.invalid` email addresses. It populates business records only and is safe to rerun on the same demo workspace. The dashboard calculates figures from those records.
3. In **Authentication → URL Configuration**, set **Site URL** to `http://localhost:3000` for local development. Allow both `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/callback?recovery=1`. Use the exact deployed origin for the equivalent production entries. Keep the Email provider enabled. With email confirmation or recovery enabled, open the link in the same browser that initiated the flow so the PKCE code verifier is available.
4. Add the missing values to the existing `.env.local` using [.env.example](.env.example) as a template. Preserve the existing URL and publishable key. In Supabase, copy a **secret** API key for `SUPABASE_SECRET_KEY`. In Google AI Studio, create a Gemini API key in a project with the desired free-tier quota. Set `APP_URL=http://localhost:3000` and visit exactly that origin.
5. Start the app, register, and confirm your email. A confirmed public signup opens its private **Demo workspace** as an employee. Only an operator should explicitly grant membership in the shared workspace. To bootstrap a shared administrator, use the SQL Editor after registration and substitute the exact registered email.

```sql
update public.profiles p
set role = 'administrator', active = true, demo_enrollment = 'legacy'
from auth.users u
where p.id = u.id and lower(u.email) = lower('your-registered-email@example.com')
returning p.id, p.role, p.active;
```

An authorized project operator can provision additional members with the same statement and either `manager` or `employee`. To revoke shared access, set `active = false` for the exact member. To revoke demo access, set `demo_enrollment = 'disabled'` for the exact profile. These changes retain records and audit history. Keep at least one active administrator. Managers and administrators can review sensitive workflow requests from **Notifications → Pending approvals**. Reviewers see the proposed change and affected IDs. Workflow history and output remain private to the owner. Privileged audit readers can view the workspace-wide audit log.

## Upgrade the deployed workspace

1. Prepare a Vercel release with this code and the existing server environment variables. Set production `APP_URL=https://intent-os-roan.vercel.app`. Keep `SUPABASE_SECRET_KEY` and `GEMINI_API_KEY` server-side.
2. In Supabase **Authentication → URL Configuration**, set **Site URL** to `https://intent-os-roan.vercel.app` and allow both exact production destinations:
   - `https://intent-os-roan.vercel.app/auth/callback`
   - `https://intent-os-roan.vercel.app/auth/callback?recovery=1`

   Keep email confirmation enabled. Use the default confirmation and recovery email links, or templates that forward to these same PKCE callbacks. Users should open the email link in the browser that started the request. Keep the equivalent local entries if needed.
3. In the same Supabase project, open **SQL Editor → New query**. Paste and run [the complete demo migration](supabase/migrations/202612080004_demo_workspaces.sql) once. The existing three migrations and optional shared seed have already been applied in this deployment. Schedule the migration immediately before promoting the prepared Vercel release. The old build's unscoped service-role data reads will fail closed once the migration takes effect.
4. Promote the prepared release, then sign up with a new email, open its confirmation link, and verify **Demo workspace** appears. Check that a second newly verified account has separate order and inventory IDs and cannot see the first account's task. Sign out and exercise password recovery using a test account. Existing shared administrators should still see their shared data and approval queue.

Accounts created before the migration retain their current access. If a specific legacy user requests demo access, confirm the account is intended for onboarding and use its exact **Authentication → Users** UUID below. Leave intentionally disabled accounts untouched.

```sql
update public.profiles p
set demo_enrollment = 'eligible'
from auth.users u
where p.id = u.id
  and p.id = 'REPLACE_WITH_EXACT_AUTH_USER_UUID'::uuid
  and u.email_confirmed_at is not null
  and p.role = 'employee'
  and not p.active
  and p.demo_enrollment = 'legacy'
returning p.id, p.demo_enrollment;
```

The next authenticated session creates that account's synthetic data. Existing records stay in their original workspace.

## Production authentication and legacy demo recovery

If the workspace migration is already applied, run only [the demo access requests migration](supabase/migrations/202612080005_demo_access_requests.sql) in **Supabase → SQL Editor → New query**. Then release this code on Vercel. Keep production `APP_URL` at `https://intent-os-roan.vercel.app`, retain the two callback allowlist entries above, and keep **Confirm email** enabled. No database seed or backfill is needed.

A confirmed user with an inactive legacy employee profile can select **Request demo access**. This records a request without granting access. An operator reviews requests in SQL Editor and looks up the account in **Authentication → Users**:

```sql
select r.user_id, r.requested_at
from public.demo_access_requests r
join public.profiles p on p.id = r.user_id
join auth.users u on u.id = r.user_id
where p.demo_enrollment = 'legacy' and not p.active
  and p.role = 'employee' and u.email_confirmed_at is not null
order by r.requested_at;
```

After reviewing the account and confirming it was not intentionally denied access, approve only the exact requested UUID:

```sql
update public.profiles p
set demo_enrollment = 'eligible'
from public.demo_access_requests r, auth.users u
where p.id = r.user_id and p.id = u.id
  and p.id = 'REPLACE_WITH_REVIEWED_USER_UUID'::uuid
  and u.email_confirmed_at is not null
  and p.role = 'employee' and not p.active and p.demo_enrollment = 'legacy'
  and not exists (select 1 from public.demo_workspaces d where d.owner_id = p.id)
returning p.id, p.demo_enrollment;
```

The user can select **Check access again**. This provisions only their synthetic workspace. Existing business data and roles do not change. Newly confirmed registrations do not need a request.

### Gmail SMTP and verification mail

1. Open **Supabase → Logs Explorer → Auth Logs**. Filter around the failed signup time and look for the signup request and the SMTP detail. The application includes a provider request reference when Supabase returns one. Use the delivery error to distinguish SMTP authentication, connection or TLS, sender restrictions, and provider quotas. [Supabase Auth 500 troubleshooting](https://supabase.com/kb/troubleshooting/resolving-500-status-authentication-errors-7bU5U8)
2. In the Supabase custom SMTP settings, check that SMTP is enabled. For regular Gmail SMTP use host `smtp.gmail.com`, port `465` for implicit TLS or `587` for STARTTLS, and set both Username and Sender email to the same full Gmail address. Use a Google **app password** for that account, created after enabling 2-Step Verification. Save it only in Supabase SMTP settings. [Supabase Gmail SMTP guide](https://supabase.com/kb/troubleshooting/using-google-smtp-with-supabase-custom-smtp-ZZzU4Y) · [Google app passwords](https://support.google.com/accounts/answer/185833)
3. Leave the Auth email rate limit at the configured value while troubleshooting. It is separate from Gmail delivery and Gmail’s own limits. Use a test inbox you control for a single signup. If the account already exists and is unconfirmed, use **Resend confirmation email** after fixing SMTP. Follow the link in the same browser, then test password recovery and check that it returns to the production site. [Supabase rate limits](https://supabase.com/docs/guides/auth/rate-limits)

## Run locally

Use Node.js 22 and npm.

```sh
npm ci
npm run dev
```

Open [IntentOS on localhost](http://localhost:3000). For a production-style local run, use `npm run build` and then `npm start`.

| Variable | Use |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Existing project's origin |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public Auth and RLS client key |
| `SUPABASE_SECRET_KEY` | Server-only key for database operations checked by the application |
| `GEMINI_API_KEY` | Server-only Gemini Developer API key |
| `GEMINI_MODEL` | Optional model override. Default `gemini-3.5-flash-lite`. [Gemini pricing and free-tier availability](https://ai.google.dev/gemini-api/docs/pricing) |
| `APP_URL` | Exact local or deployed origin used for email redirects and origin checks |

## Try these commands

- “Investigate today's failed payments.”
- “Generate last month's sales report as a CSV.”
- “Find low-stock accessories and create restocking tasks.”
- “Show pending orders requiring attention.”
- “Show customer profiles for Avery.”
- “Find failed payments in November and calculate November sales.”
- “Move order DEMO-O01 to processing.” Use a manager or administrator. The workflow presents a reviewable change and validates the current order status before writing.
- Follow up with “Use that same period for a sales report” or answer a clarification with “Use November 1 through November 30.”

Use **Cmd/Ctrl + K** to submit or navigate. Review the proposed plan, then choose **Execute**. When an approval has been decided in the manager queue, the owner can choose **Continue execution**. If a worker was interrupted, resume after its lease expires. A failed step can be retried from the inspector when eligible.

## Architecture and security

- **Authentication.** Supabase Auth uses PKCE, server-managed HttpOnly cookies, verified sessions on protected routes, and server-side role checks. Supabase RLS exposes only the current profile to the user's token. The browser has no direct grants to business data, workflow records, approvals, or audit tables.
- **Interpretation.** The server sends the objective, relevant structured context, and a constrained JSON schema to Gemini over HTTPS. Zod validates the response. No database rows, credentials, arbitrary SQL, or generated code are sent to or executed by Gemini.
- **Planning.** The planner enumerates eligible action combinations for up to six goals. It deduplicates equivalent nodes, combines compatible payment reads, honors prerequisites, and picks the least-cost supported DAG. A tie favors narrower reads. Actions define permissions, cost, dependencies, input/output contracts, preconditions, write effects, verification, and retry eligibility.
- **Execution.** Persisted workflow and step states are protected by short leases. A request runs dependency-ready reads in parallel and processes writes in order. Membership and permissions are checked again before actions. Order status changes require an unexpired approval that matches the affected order and transition. Restocking uses the review preference, deduplicates open tasks, and enforces the stock threshold in the transaction.
- **Recovery.** Idempotency receipts and state verification are written in the same transaction as the change. Temporary action failures get one bounded automatic retry. Failed steps can be retried independently. Cancellation stops future writes. An already verified write remains visible and auditable. There is no general-purpose automatic rollback across multiple steps.
- **Measurement.** Sales figures aggregate completed payments in USD. Dates and natural-language periods use UTC. The comparison chart records actual business-page visits and accepted intent submissions per user and day. These are different interaction types and do not establish a causal improvement percentage. Stock charts display a current point until historical snapshots are collected.
- **Data scope.** Explicitly activated members retain the shared workspace. A verified public signup gets a personal synthetic catalog, orders, payments, tasks, workflows, and reports. Session-scoped RLS protects business reads. Mutations and workflow leases enforce the workspace ID again in PostgreSQL. Demo employees can read synthetic business data, generate reports, and create tasks, including restocking after selecting Execute. Order mutations, shared approvals, and shared audit browsing remain restricted.

## API inventory

The frontend uses [lib/services.ts](lib/services.ts). The Next.js handler validates input, checks the session and permissions, and returns JSON errors with appropriate status codes.

| Area | Routes relative to `/api` |
| --- | --- |
| Auth | `GET /auth/session`, `POST /auth/login`, `/auth/register`, `/auth/logout`, `/auth/reset-password`, `/auth/update-password` |
| Business | `GET /orders`, `/transactions`, `/customers`, `/customers/:id/activity`, `/products`, `/inventory`, `/tasks`; `PATCH /orders/:id`, `/tasks/:id`; `POST /tasks`, `/inventory/:id/restock` |
| Reporting | `GET /analytics?days=30`, `/reports`, `/reports/:id/preview`, `/reports/:id/export?format=pdf`; `POST /reports`, `/interactions` |
| Workspace | `GET /activity`, `/notifications`, `/audit`, `/settings/preferences`, `/settings/permissions`, `/settings/integrations`; `PATCH /settings/preferences` |
| Intent and workflows | `GET /intents`, `/workflows`, `/workflows/:id`; `POST /intents`, `/intents/:id/workflow`, `/workflows/:id/execute`, `/workflows/:id/clarification`, `/workflows/:id/cancel`, `/workflows/:id/steps/:stepId/retry` |
| Approvals | `GET /approvals`; `POST /approvals/:id/approve`, `/approvals/:id/reject` |

Record endpoints accept supported filters such as `status`, `from`, `to`, `category`, or `lowStock` depending on the resource. Pass `limit` (1–100), `offset`, and `sort` on supported list endpoints for API pagination. The current record views also provide local search, sorting, and pagination. Send a UUID `Idempotency-Key` header on retryable writes and reuse it for the same request.

## Verification

```sh
npm test
npm run typecheck
npm run lint
npm run build
npm audit
npm run test:postgres
CHROME_PATH="/path/to/chrome" npm run test:browser
```

- Unit tests cover planning, ambiguity, contract validation, isolated Gemini responses, sales totals, and PDF/CSV generation.
- PostgreSQL tests create a **new disposable local cluster** with minimal stand-ins for Supabase auth roles. They apply the actual migrations, run the optional business seed, and verify role enforcement, profile RLS, approval, expiry, denial, verified writes, audit, receipt reuse, restocking deduplication, and cancellation fencing. Install PostgreSQL server and client binaries before running them.
- Chrome tests run against a local Supabase Auth HTTP fixture. They verify cookie persistence, protected routes, logout, origin checks, and desktop/mobile navigation. Workflow responses in the browser are isolated fixtures. These tests have no access to the hosted Supabase project or Gemini.
- Live verification requires the configured keys and applied schema. With an activated manager account, confirm that natural-language submission contacts Gemini, run a restocking or order workflow, then check the affected table and the audit log after reloading.

## Deploy to Vercel

Import this repository as a Next.js project. Use Node.js 22, `npm ci`, and `npm run build`. Add the variables above to the server environment and set `APP_URL` to the exact deployment origin. Add the deployed callback URLs to Supabase and set its production Site URL. Apply migrations to the target project before testing a deployment. Keep synthetic seeding optional. Deployment, provider billing, and hosted migrations are separate operator actions.

## Limits

Workflows cover the registered business operations only. They are request-driven and checkpointed, with no background queue. One workflow action can inspect up to 500 records, one restocking action can touch up to 25 items, and unpaginated business queries cap at 10,000 rows. Reports are sales snapshots rather than general report templates. There is no multi-tenant workspace selector, full inventory history, or billing integration.
