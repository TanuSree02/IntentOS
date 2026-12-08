# IntentOS

IntentOS is an intent-native business workspace for **SNH-WD-05 · WebIntentOS: Intent-Based Web Navigation**. Interpret a goal, build an executable plan, validate access, run registered actions, independently verify writes, and retain an auditable history. [Official Web Development problem statement](https://snh.hiringspectov.com/tracks/web-dev/)

## Connect the existing Supabase project

1. In the project's **SQL Editor**, start a new query for each migration below. Paste the entire file, select **Run**, and wait for success before opening the next query. Run them in order once on a fresh workspace. The migrations create tables, access policies, and transactional execution functions.
   - [202612070001_workspace.sql](supabase/migrations/202612070001_workspace.sql)
   - [202612070002_execution.sql](supabase/migrations/202612070002_execution.sql)
   - [202612070003_approval_cancellation.sql](supabase/migrations/202612070003_approval_cancellation.sql)
2. Optional demo data. Execute [seed.synthetic.sql](supabase/seed.synthetic.sql) in a separate query. The seed uses reserved `DEMO-` IDs and `example.invalid` email addresses. It populates business records only and is safe to rerun on the same demo workspace. The dashboard calculates figures from those records.
3. In **Authentication → URL Configuration**, set **Site URL** to `http://localhost:3000` for local development. Allow both `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/callback?recovery=1`. Use the exact deployed origin for the equivalent production entries. Keep the Email provider enabled. With email confirmation or recovery enabled, open the link in the same browser that initiated the flow so the PKCE code verifier is available.
4. Add the missing values to the existing `.env.local` using [.env.example](.env.example) as a template. Preserve the existing URL and publishable key. In Supabase, copy a **secret** API key for `SUPABASE_SECRET_KEY`. In Google AI Studio, create a Gemini API key in a project with the desired free-tier quota. Set `APP_URL=http://localhost:3000` and visit exactly that origin.
5. Start the app, register, and confirm your email if required. New users start as **inactive employees**. Activate the first administrator through the SQL Editor after registration. Replace the sample email with the exact registered email.

```sql
update public.profiles p
set role = 'administrator', active = true
from auth.users u
where p.id = u.id and lower(u.email) = lower('your-registered-email@example.com')
returning p.id, p.role, p.active;
```

An authorized project operator can provision additional members with the same statement and either `manager` or `employee`. To revoke workspace access, set `active = false` for the exact member. Keep at least one active administrator. Managers and administrators can review sensitive workflow requests from **Notifications → Pending approvals**. Reviewers see the proposed change and affected IDs. Workflow history and output remain private to the owner. Privileged audit readers can view the workspace-wide audit log.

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
- **Data scope.** This is a single shared business workspace with explicit membership. Intents, workflows, reports, and notifications are owner-scoped. Employees see their own and assigned tasks. Managers and administrators can review the shared task queue, pending approvals, and audit log.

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
