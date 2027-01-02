# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

GraceBooks is a finance/membership management system for Tagaytay United Methodist Church, built as a static Firebase Hosting site — no build step, no bundler, no npm dependencies. Each page in `public/` is a self-contained HTML file with inline `<style>` and `<script>` blocks. Firebase is loaded via CDN `<script>` tags using the **compat** SDK (v10.7.1), not the modular SDK.

## Commands

There is no build/lint/test tooling in this repo (no `package.json`). Common operations are via the Firebase CLI:

```
firebase deploy --only hosting --project gracebooks-7eebc
firebase deploy --only firestore:rules --project gracebooks-7eebc
firebase deploy --only storage --project gracebooks-7eebc
```

On Windows, deploys are typically run as `cmd /c firebase deploy --only hosting --project gracebooks-7eebc` (per `PHASE-PLAN.md`). The default project is `gracebooks-7eebc` (set in `.firebaserc`).

To preview locally, serve `public/` with any static file server (e.g. `firebase emulators:start --only hosting` or `npx serve public`) — pages assume relative links to siblings in the same directory.

## Architecture

### Page structure
Every feature lives in its own top-level HTML file in `public/` (e.g. `tithe-entry.html`, `expenses.html`, `reports.html`, `print-report.html`). There are no shared JS modules or templates beyond `auth.js` — each page duplicates its own markup, styles, and Firestore logic inline. When fixing a bug or adding a feature, expect to edit a single large HTML file (many are 1,000–2,000+ lines).

`index.html` is the login screen and main dashboard. After login it renders a role-specific menu (the `menus` object keyed by role name) linking to the pages that role is allowed to use. `dashboard.html` is a dead redirect stub back to `index.html`.

### Auth flow (`auth.js`)
Loaded by every authenticated page after the Firebase compat scripts. Provides:
- `requireGraceBooksAuth()` — call once per page; redirects to `index.html` if not signed in, otherwise resolves `window.graceBooksAuthReady` with the user's profile and fires a `gracebooks-auth-ready` DOM event.
- `getGraceBooksProfile(user)` — fetches/caches the `userProfiles/{uid}` Firestore doc (role + name) into `sessionStorage` under `graceBooksUser`.
- `graceBooksLogout()` — signs out and clears `sessionStorage`.

Login uses Firebase Auth email/password with synthetic emails (`username@gracebooks.local` unless an `@` is already typed). Roles live in the `userProfiles` Firestore collection, looked up by UID (Firestore rules call `role()`). They are ALSO copied onto each Auth user's `role` **custom claim**, because `storage.rules` cannot read Firestore: `scripts/security-migration.js` syncs every claim from `userProfiles` in the deploy workflow before the rules deploy (idempotent, prints counts only), and `scripts/provision-user.js` sets it for new accounts. A token minted before its claim existed has no `role`; `storage.rules` treats that as the old signed-in-only behaviour (`legacyToken()`) until it refreshes, so nobody is locked out. Client-side writes to `userProfiles` are denied; accounts are provisioned with the "Provision GraceBooks User" workflow (see `AUTH-MIGRATION.md`). **The repository and its Actions logs are public: never print a password, name, email or amount from a workflow script.** The provisioning workflow takes no password input; a generated temporary password goes to `pendingPasswords/{uid}` (Admin SDK write; Treasurer read/delete only), which `index.html` shows the Treasurer as "New account passwords to hand out" with a "Handed out" button that erases it.

### Roles
Defined roles (see `AUTH-MIGRATION.md` and `firestore.rules`): `Treasurer`, `Pastor`, `Finance Chair`, `Chairperson`, `Deaconess`, `Admin Assistant`, `Auditor`, `District`, `Money Counter`, `Membership Secretary`, `Finance Committee`. Treasurer is the primary editor for nearly all financial collections; most other roles are read-only or scoped to a single page (e.g. Membership Secretary only sees attendance/member tools, Money Counter only sees income entry). `Finance Committee` is a read-only role scoped to Reports, Print Report, and Budget vs Actual, plus a restricted view of Financial Overview (see below) — distinct from `Finance Chair`, which is part of the report-workflow approval chain.

`Money Counter` is **create-only**, and that asymmetry is easy to trip over: per `firestore.rules` it may `create` on `income` and on `members` but has no `update` on either, and no `read` on `income` at all. So `tithe-entry.html` must never write a `members` document that already exists (a `setDoc` onto an existing id is an *update* and fails for that role - hence `createNewMemberDoc()`'s transactional "first genuinely free id" allocation, used both by a new member typed during income entry and by the topbar **"Add New Tither"** dialog, which adds a tither with no income entry - duplicate-name check, audit `tither_added`, reached from the Money Counter menu via `tithe-entry.html?addTither=1`). `firestore.rules` accepts a Money Counter's `members` create only when `memberId == docId` and `first`/`last` are non-empty strings of at most 100 characters, and must never navigate a Money Counter to `income-log.html` or any other page that reads `income`.

Any signed-in user can change their own password from the dashboard topbar (`index.html`, the key icon) via Firebase Auth reauthentication + `updatePassword` — this does not touch `userProfiles` (which stays server-provisioned only) and works the same for every role.

`financial-overview.html` is restricted to `Treasurer`, `Pastor`, `Auditor`, and `Finance Committee` (any other role is redirected to `index.html`). Only `Treasurer` sees transaction-level detail and the add/transfer/withdraw/cash-control mutation controls (elements marked with the `treasurer-only-financial` class, toggled in `applyFinancialRoleAccess()`); `Pastor`/`Auditor`/`Finance Committee` see account balances and the Cash Level Monitoring (Green/Yellow/Red/Black) card with its explanations, but not the transaction list, account-detail transaction history, or Statement generator.

### Data model (Firestore, see `firestore.rules`)
Key top-level collections: `userProfiles`, `userSignatures`, `income`, `expenses`, `members`, `attendance`, `churchObligations`, `reportReviews` (report workflow/approval state), `liquidationRequests`, `specialProjects` / `specialProjectEntries` / `specialProjectCosts`, `auditLogs`, `budgets`, `settings`, `reportArchive` (saved/versioned report snapshots, see below), `cashVouchers` (digital cash vouchers, see below), `countSheets` (photographed Sunday count sheets, see below), `dollarEntries` (US$ held, Financial Overview only - never added to a peso total), `historicalMonthly`/`historicalAnnual` (imported 2018-2025 history, trend displays only - see Historical data). Access is gated per-collection by role via the `hasRole([...])` helper in rules; there is a catch-all deny at the bottom (`match /{document=**}`).

### Audit logging
Mutating flows (expense create/update/delete, receipt removal, payroll generation, etc.) write to the `auditLogs` collection via a local `writeAuditLog(action, docId, beforeData, afterData, summary)` helper duplicated per page (see `expenses.html`). Follow this pattern — capture before/after snapshots and a human-readable summary — when adding new mutating actions. Only `Treasurer`/`Auditor` can read `auditLogs`. The collection is **append-only**: any signed-in user can create an entry, but only with `actorUid` equal to their own uid (so every writer must set `actorUid: user.uid`), and nobody - the Treasurer included - can update or delete one (Admin SDK scripts bypass rules). A writer that needs idempotency must skip existing ids rather than `set()` over them (see the backfill in `audit-log.html`).

### Security conventions
- Any user-entered text (member names, notes, payees, titles, categories) goes through an escape helper before `innerHTML`; inside an inline `onclick="fn(...)"` argument use `escHtml(JSON.stringify(value))` - HTML-escaping alone is decoded before the JS runs. The `members` roster and `income` text are writable by `Money Counter`, the lowest-trust role, and are shown to the Treasurer.
- **Report approvals** (`reportReviews`): only the Treasurer edits freely. Each other signer may take only their own step from the expected status (Auditor `submitted_to_auditor` -> `submitted_to_finance`/`returned_by_auditor`, Finance Chair `submitted_to_finance` -> `routed_to_chairperson`/`returned_by_finance`, Chairperson -> `routed_to_pastor`, Pastor -> `finalized`), add a signature whose `uid` is their own, keep every earlier signer's signature identical, change only routing/state keys, and append exactly one `history` entry with their own `actorUid`. A change to `report-workflow.html`'s transitions needs the matching rule change.
- **Certificates**: `certificates` is Treasurer/Pastor only. The public QR page (`verify-certificate.html`) reads `certificateVerifications/{id}` - `{certNo, memberName, periodLabel, grandTotal, issuedAt, status, fullySigned, updatedAt}` - kept in sync by `certificate-of-giving.html` (`syncVerification()` on issue/regenerate/void/sign/delete; the Treasurer's page load backfills stale copies) and by `scripts/security-migration.js` on deploy; keep the three shapes in step. Public `get` only (no list); the Pastor may only change `fullySigned`/`updatedAt`.
- **Read limits**: `settings` - a Money Counter reads only `yearsConfig`. `attendance` (now holding guest names) - only `Treasurer`, `Membership Secretary`, `Pastor`, `Deaconess`, `Auditor`, `District`, `Finance Chair`, `Chairperson`, `Finance Committee`.
- `firebase.json` sets `X-Frame-Options: SAMEORIGIN` / `frame-ancestors 'self'` (the Report Preview iframe is same-origin, so it still works), `nosniff`, a referrer policy and `Cache-Control: no-cache` on HTML/JS/JSON so a deploy reaches phones immediately.
- **Zoom in the installed app.** Every page except `print-report.html` (and the `dashboard.html` redirect stub) carries a small head snippet right after its viewport `<meta>`: in the installed app (`display-mode: standalone/fullscreen/minimal-ui`, iOS `navigator.standalone`, or `window.Capacitor`) it switches the viewport to `user-scalable=no`, blocks iOS `gesturestart`, sets `touch-action: pan-x pan-y` (no double-tap zoom) and keeps iOS fields at >= 16px. A plain browser tab keeps zoom (accessibility). `print-report.html` stays zoomable because its phone layout shrinks the whole statement to fit. Copy the snippet into any new page.

### File uploads (Storage rules)
Upload surfaces, each with its own path prefix and constraints (`storage.rules`):
- `expense-receipts/{expenseId}/{fileName}` and `project-proofs/{entryId}/{fileName}` — images/PDF, ≤5MB.
- `signatures/{uid}/{fileName}` — png/jpeg/webp, ≤2MB; read by finance roles only (never Money Counter / Membership Secretary - a signature image can be forged onto paper); write by a signer role (`Treasurer`/`Pastor`/`Auditor`/`Finance Chair`/`Chairperson`/`District`) under their own uid.
- `liquidation-receipts/{requestId}/{uid}/...` — staff (`Pastor`/`Deaconess`/`Admin Assistant`) under their own uid, or the Treasurer.
- Every read in `storage.rules` uses `financeReader()` (all roles except Money Counter and Membership Secretary); roles come from the token claim (see Auth flow).
- `voucher-signatures/{voucherId}/{fileName}` — images only, ≤2MB, Treasurer-only write/delete. Holds a cash voucher's "Received by" signature — distinct from `signatures/{uid}/...` above because the receiver (a vendor, a driver, staff) is usually not a system user with their own uid; their signature is captured on the Treasurer's device instead and is owned by the voucher, not by an account.

### Feature notes (read before changing a page)
Full detail for each feature lives in **`FEATURE-NOTES.md`** (one section per heading below). Read the matching section before editing that page - it lists the data shapes, audit actions and which helpers are verbatim copies to "keep in step" across pages.
- Report Archive (saved/versioned reports)
- Membership roll (`members.html`)
- Historical data (2018-2025) - `historical-import.html`, `historicalMonthly`, `historicalAnnual`
- Income Log - viewing, editing and deleting income entries (`income-log.html`)
- Cash Vouchers
- Count Sheets
- Created funds and Deductions Payable History (`financial-overview.html`)
- Dollar Account (`financial-overview.html`)
- Council Dashboard (`council-dashboard.html`)
- Budget vs Actual — Cash Budget tab (`budget-vs-actual.html`)
- Special Projects — proceeds postings (`special-projects.html`)
- Smart Monthly Payroll (`expenses.html`)
- Receipt Recovery (`receipt-recovery.html`)
- Shared JS beyond `auth.js`
- Report workflow
- Print Report — Statement of Receipts and Disbursements basis

**Hard rules from those notes (never break):**
- Historical collections (`historicalMonthly`/`historicalAnnual`) are trend-only: never written into `income`, `expenses`, `budgets` or any balance source.
- Print Report is General Fund basis; the Building Fund is ALWAYS restricted; transfers are not income/expense; Beginning/Ending Balance stay on the same basis (payroll withholdings and Building Fund money held are subtracted at both ends) so the reconciliation check stays green and periods carry over.
- A normal `print-report.html` (no `review=1`) must render exactly as before - review UI only in review mode, `review-only`/`data-export-skip` so print and Excel stay clean. Verify `#export-table` against the previous version when touching it.
- Helpers marked "copied from X - keep in step" (print-report basis helpers in council-dashboard/budget-vs-actual, `mapTypeToAccount`, `resolveExpenseReceipts`, `aliasIncomeLine`, pass-through label logic, `getCashLevel`/trend helpers, `memberFullName`, attendance average) must change in every copy.
- `expenses.html` never deletes a liquidation request's receipt (only files under its own `expense-receipts/{id}/`, never `receiptSharedFromLiquidation`).
- Count sheets: never delete a `countSheets` doc or unlink income; weekly logic ignores `scope === 'month'` docs; Money Counter is create-only (client-allocated ids, no second `setDoc`).
- Money amounts are compared in integer centavos where totals must tie (liquidations, proceeds postings).
- Council Dashboard shows counts/percentages only - never giver names or per-person amounts.

### Real-time vs one-time reads
Project convention (see `PHASE-PLAN.md` Standing Notes): prefer one-time Firestore fetches for new features to avoid continuous read costs. `financial-overview.html` is a deliberate exception that still uses real-time listeners — **do not change its listener behavior without explicit approval**, and avoid touching its logic/design when implementing unrelated enhancements.

## Working in this repo

- `FEATURE-NOTES.md` holds the detailed per-feature notes; when you add or change a feature, update its section there (and the index/hard rules here only if a rule changes).
- `PHASE-PLAN.md` is the authoritative running log of completed/in-progress/pending work, organized by phase. Check it before starting work to see current priorities and standing constraints, and update it when phase status changes.
- `AUTH-MIGRATION.md` documents the Auth/Firestore provisioning steps for new role accounts — required reading before changing anything in `userProfiles` access patterns.
- Files matching `AUTH-CREDENTIALS.local.md`, `AUTH-USERS.local.json`, `auth-users-import.json`, `auth-users-existing.json`, `auth-profiles.json` are gitignored local secrets — never commit real credentials here.
- Because there's no shared component layer, a fix that applies to one page (e.g. a date-formatting bug) usually needs to be located and fixed independently in every other page that duplicates similar logic.
