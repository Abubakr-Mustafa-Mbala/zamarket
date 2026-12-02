# ZaMarket: project map (for review)

This map shows where everything is, so the code can be checked against the Growth Operating System specification. Snapshot of commit `main`, 2 December 2026.

**Not included:** API keys or secrets (`.env.example` holds placeholders only), customer or order records (one exported orders CSV was removed), `node_modules`, and build output.

## Stack

- **Frontend:** React and Vite (`src/`), deployed on Netlify from GitHub.
- **Database:** Supabase Postgres. Security is enforced in the database through row-level security and `security definer` functions that check the caller's role.
- **Server:**
  - Netlify functions (`netlify/functions/`).
  - A background worker (`machine-worker-background.js`) that runs for up to 15 minutes and receives tasks signed with HMAC (`netlify/worker.js`).
  - An edge function for SEO HTML (`netlify/edge-functions/seo.js`).
- **Scheduled work:** Netlify scheduled functions plus one GitHub Actions workflow. Nothing depends on the founder's computer.
- **AI:** the OpenAI Responses API, with web search, for discovery, research, ABM and backlinks (`netlify/discovery-core.js`, `netlify/abm-core.js`, `netlify/seo-core.js`).

## The acquisition machine: where each part lives

| Part | Frontend | Server | Database (section in `supabase/run-in-supabase.sql`) |
| --- | --- | --- | --- |
| Find my car / product requests, matching | `src/pages/public/Find.jsx`, `src/pages/marketing/Wanted.jsx` | — | 44 |
| Lead (buyer) discovery | `src/pages/marketing/Discovery.jsx` | `discover-tick.js` (every 20 min), `discover.js`, `discovery-core.js` | 45–47, 51 |
| ABM (business accounts) | `src/pages/marketing/Abm.jsx` | `abm-tick.js` (every 30 min), `abm-core.js` | 48, 50, 52, 53 |
| OpenStreetMap weekly download | ABM → Profiles panel | `.github/workflows/osm-zambia.yml`, `scripts/osm-extract.mjs`, `netlify/functions/osm-ingest.js` | 54 |
| SEO engine, Search Console, backlinks | `src/pages/marketing/SeoEngine.jsx` | `seo-tick.js` (hourly), `seo-jobs.js`, `seo-core.js` | 49–51 |
| Internal links, content ideas, SEO check at publish | `src/components/PageLinks.jsx`, `SeoEngine.jsx` | `edge-functions/seo.js` | 50 |
| Revenue attribution | `src/pages/marketing/Briefing.jsx`, `src/lib/traffic.js` | — | 50 |
| Daily briefing (email) | `Briefing.jsx` | via `run_growth_jobs` | 50, 54 |
| Inquiries per day, cost per inquiry, who to call | `src/pages/marketing/Inquiries.jsx`, `src/lib/inquiries.js` | — | 54 |
| Paid-ad channel tracking (gclid, utm, src=metaads) | `src/lib/channel.js`, `src/lib/analytics.js` | — | — |
| Facebook / Instagram / Meta ads reporting (read-only) | Inquiries page | `meta-core.js`, `meta_sync` job | 54 |
| Notifications (one per event, exact links, email, phone alerts) | `src/components/ActionBell.jsx`, `src/lib/notifications.js`, `src/lib/useOpenParam.js` | `alert-tick.js` (every 2 min), `public/sw.js` | 56 |
| Marketing manager role | `src/pages/marketing/MyRole.jsx`, `Sales.jsx`, `MkPartners.jsx`, `src/components/Shell.jsx` (menu and route guard) | — | 55 |
| Customer Finder, Leads, Today | `src/pages/marketing/` | — | earlier sections |
| Affiliates, referrals, academy | `src/pages/admin/Partners.jsx`, `academy/` | — | earlier sections |
| Marketing hub (workspaces, tool list) | `src/pages/marketing/MarketingHub.jsx`, `src/lib/marketingTools.js` | — | — |

## Database

- `supabase/run-in-supabase.sql` is the upgrade bundle, in 58 sections.
- Each section after the base schema is also kept on its own in `supabase/migrations/` (`*_REVIEW.sql`).
- The base tables are in `supabase/schema.sql`.

## Environment variables (names only)

- **Netlify:**
  - Supabase and email: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`
  - OpenAI: `OPENAI_API_KEY`, plus the `OPENAI_*_MODEL` overrides
  - Machine: `MACHINE_SECRET`, `DISCOVERY_MAX_SEARCHES`
  - Search Console: `GSC_SERVICE_ACCOUNT_JSON`, `GSC_SITE`
  - Meta: `META_ACCESS_TOKEN`, `META_PAGE_ID`, `META_AD_ACCOUNT_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION`
  - Push notifications: `VAPID_*`
  - WhatsApp templates: `WHATSAPP_*`
  - Search engine pings: `INDEXNOW_KEY`
- **GitHub:** `OSM_INGEST_KEY`

## Tests

- Run with `node --test tests/*.test.mjs`. There are 573 tests and all pass.
- They are unit and contract tests with mocked providers. They are **not** proof that anything works in production.

## Status against the specification (honest)

- **Verified in production by the founder:**
  - Search Console sync
  - the keyword suggestions job
  - Find my car submission
  - discovery diagnostics and cost recording
  - ABM producing prospects
- **Implemented, not yet verified in production:**
  - the weekly OpenStreetMap download (needs SQL 54, the key and a first GitHub run)
  - the Meta reporting (needs a token)
  - the Inquiries page with real data
  - the Marketing manager role (needs SQL 55 and a real manager account)
  - revenue attribution on a real order
  - the daily briefing email
  - the rebuilt notifications (needs SQL 56)
- **Broken or blocked:** live Overpass map search from Netlify, which times out. It is replaced by the weekly download.
- **Missing (relative to the specification):**
  - one unified opportunity pipeline for buyers, sellers and partners
  - the seller recruitment pipeline stages
  - a configurable per-offer scoring editor
  - an evidence view for each score criterion
  - automation levels 0–4 and an emergency pause for everything
  - separate budgets per category (AI is capped today; advertising is logged and read, not capped)
  - Google Ads API reporting (spend is entered by hand today)
  - publishing to social media
  - agency and employee accounts with targets
  - contribution profit per transaction after acquisition costs
- **Known limit:** for the Marketing manager role, product cost columns and per-run AI costs are hidden in the interface but can still be read from the database directly. Everything else is enforced in the database.

## SQL 57 release checks

Ambrose runs the acquisition workflow using an existing founder or operations account. Those roles can set up and own follow-ups, approve outreach, and link paid bookings. Leave the Marketing Manager role unassigned until sales are generating income and a manager is hired. Use Ambrose's account for the end-to-end staging check. Check the optional manager permissions separately with a staging account.

- New database: load the base schema, then apply the upgrade bundle. Existing database: apply pending numbered migrations in order. If through SQL 56, apply only the SQL 57 migration before updating the frontend and functions.
- On staging, verify that each office follow-up has an owner, an active campaign and a due date. From a marketing session, verify follow-up and draft access. From a founder or operations session, verify approval, booking credit, and that a changed draft requires fresh approval.
- Verify that an unpaid booking cannot be credited and a paid booking can be credited once. Check that recording a second paid booking for the same office produces one repeat booking.
- Verify with actual database role sessions that marketing can read the filtered research screens while raw research records and spend are blocked. Verify that workers and GitHub ingestion still work with their service credentials.
- Rebuild recent attribution after release so historical records classified as paid on delivery alone are refreshed. Check a buyer request against a listing that meets preferences, a possible match, and a listing that becomes unavailable.
- Record the actual variable costs in kwacha for each linked office booking. The campaign shows contribution after those costs when every currently counted booking has a cost recorded. Check this against payment and refund records before using it to make spend decisions.
- Check seller activation in Marketing → Affiliates & sellers. An approved seller can move from needing a listing to awaiting a first payment to having a recorded paid order.
- SQL 57 covers the office acquisition pilot, the buyer match refresh, and acquisition controls. Social publishing, direct Google Ads management, external agency access and a general cross-channel strategy engine are separate work.


## SQL 58 developer handoff

Ambrose operates the system from his Founder or Operations account. The Marketing Manager role stays unassigned until the business is making sales and you hire someone. Confirm Ambrose can use his existing account before granting or changing any role.

### Release order

1. Restore a sanitized staging copy. Identify the last applied numbered SQL section. Apply only the missing sections in order. SQL 58 depends on SQL 57. A fresh project needs the base schema followed by the upgrade bundle.
2. Build and deploy a staging frontend and server with the matching source. Test the permissions through real Founder, Operations, Marketing, and nonstaff sessions. The local JavaScript suite includes source and fixture checks. Run the database and platform checks below on staging.
3. In Marketing → Campaigns, create and activate a tracking campaign for office lunches. In Acquisition plans, enter the offer, area, qualification criteria, target, owner and due date. Ambrose approves work, uses the connected tools, and records outcomes. Begin with no paid spend unless a specific test receives approval.
4. Verify the first cleared payment and repeat order. Link both to the account and campaign. Record delivered cost and acquisition cost. Verify the amounts against payments, refunds and invoices before treating the resulting contribution as evidence for scaling.

### What SQL 58 adds

Campaign plans reuse existing campaign codes and CRM leads. The objective prepares a channel checklist with reasons and links into the corresponding workspaces. Draft, active, paused, completed and archived states are stored. Ambrose or another authorized operator can own a plan. Founder or Operations approves external tasks, and an ad task requires an internal reservation. Work completion and approvals require a note and are recorded in the event history.

The budget ledger reserves and reconciles amounts under a database lock. Repeated submissions with the same reservation ID return the original record. A provider can still charge more than reserved. Record the actual amount and the ledger will block further reservations while over budget. Live ad limits and pausing are handled by the platform in this release.

Campaign results distinguish CRM stages, attributed paid orders, paying offices, recruited sellers with a paid sale and affiliates with a paid sale. The office workflow reports repeat bookings and contribution when costs have been recorded. These measures have different units and may overlap. They must not be added together as a single acquisition total.

### Acceptance for the complete vision

| Area | What the developer must demonstrate |
| --- | --- |
| Strategy and coordination | From a single offer, audience, target and budget, generate a plan across relevant channels. Show the evidence for channel choices and targeting, what a human must approve, and why changes were recommended. SQL 58 provides objective-based templates and a work queue. Live cross-channel orchestration, independent per-action automation levels, and outcome-driven strategy selection remain open. |
| Shared CRM | Run one buyer, seller and partner through discovery, verification, contact, qualification, offer and outcome. Preserve distinct organizations, contacts, locations and opportunities. Show the source, campaign, owner, next action, opt-out and history in the same workflow. The release groups linked existing leads by campaign. Full multi-opportunity identity and unified seller/partner stages remain open. |
| Discovery and ABM | Stage a weekly map run with usable records, zero records and a controlled failure. Check evidence links, separate fit from buying intent, confirm missing evidence remains unknown and hard exclusions win, and verify duplicate and retry handling. Test a hand-entered, inbound and automatically found opportunity separately. |
| Buyer matching | Test a strict vehicle requirement, an optional preference, changed price, stock loss, republishing and consent withdrawal. Check that a buyer receives at most one eligible notification for the same match. The release supports possible matches and stale matching updates. Confirm remaining mandatory fields and delivery feasibility for other categories. |
| Organic acquisition | Verify live Search Console data, indexable stock-backed pages, approved changes, accurate backlink verification and one paid organic outcome. Keep keyword ideas clearly distinct from measured performance. |
| Social, Meta Ads and Google Ads | Connect only approved accounts. Verify reporting, revocation, failure handling and tracking with test accounts. Stand up publish and inbox workflows after scope and provider approvals. Before advertising from ZaMarket, test estimate, authorization, actual charge, repeated submission, spend cap, provider cancellation and status reconciliation. Current Meta reporting and manual Google spend do not provide those execution controls. |
| Seller and Lead Getters | Follow one seller through recruitment, application, approval, live listing and first cleared sale. Validate tagged application evidence. Follow a referral, affiliate, employee, agency and partner through an owned opportunity and eventual sale. Check duplicate reward prevention, restricted assignments, agreed compensation, refunds and overlapping attribution. Employee, agency and partner portals and workflows remain open. |
| Security and delegation | Exercise UI and direct API calls for Ambrose, a future manager, a scoped employee, a partner and a nonstaff user. Verify least privilege, denied cross-owner work, denied spending and payouts, approval history, and immediate revocation. Confirm data retention and consent handling, including buyer and B2B opt-outs. |
| Scheduling and reliability | Demonstrate jobs working without an open workstation over several cycles. Test retry, expiry, stale jobs, provider outages, misleading empty results and worker replay. Verify that pause controls stop the intended new work and accurately show what is still running. The plan queue pause does not stop independent provider jobs. |
| Finance and improvement | Reconcile booked vs cleared vs refunded revenue, seller or fulfillment costs, delivery, commissions, research reservations and provider ad bills. Compare actual cost per qualified opportunity and returning customer by channel. Test over-budget requests concurrently. Reinvest only after comparing contribution, with manual approval until automation has evidence and controls. |

### Staging scenarios for the new campaign workspace

- Create a service plan with Ambrose as owner. A second Marketing user should not be able to read or change that plan. A Marketing plan owner can draft and work an assigned plan but cannot activate it, authorize spend or approve external actions.
- Activate the plan and verify task approval, evidence capture and history. Try to approve ads without a reservation. Add a reservation, approve an ad task, pause the plan, and verify completion actions are rejected while paused.
- Reserve K80 twice concurrently against an approved K100 plan using different IDs. One should be rejected. Retry the successful ID and verify exactly one ledger entry. Reconcile an actual charge above its reserve and verify that available budget and the spending restriction reflect the charge.
- Open a linked lead from the plan, change its next action and verify it remains linked. Check an application with a valid campaign code and one with an unrelated code. Verify paid sales counts exclude an order that was delivered but unpaid, and exclude refunded or cancelled records.
- Complete the office lunch pilot with Ambrose. Verify payment and renewal accounting separately from marketing tasks marked done. Validate deployment with no hired Marketing Manager.
