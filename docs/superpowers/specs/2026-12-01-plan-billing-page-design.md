# Plan & billing page: design

Date: 2026-12-01. Status: built on feature/plan-billing-page; sandbox-verified (real Stripe sandbox + PGlite) and browser-checked with stubbed data; not yet on production.
Branch: `feature/plan-billing-page`, cut from origin/main at 345bf08.

## Why

Settings → Plan & billing (`app/settings/billing/page.tsx`) shows a plan badge, the storage and project
meters, and either two Upgrade buttons or one "Manage billing" button. Everything else (the card on file,
invoices, cancelling, editing billing details) happens on Stripe's hosted billing portal, so a paying
customer cannot see any of it inside Stiko.

The user shared two screenshots of another product's billing page as the reference. It has plan summary
tiles, an upgrade banner, the card on file, a billing history table with an upcoming row and PDF
downloads, and an add-on. This release brings the parts that apply to Stiko into the app.

## Decisions the user made

- **Hybrid actions.** Cancel and Resume happen inside Stiko with a confirm dialog. Typing a card number,
  editing billing details and switching plan each open the matching Stripe screen for that one task,
  then return to this page. No card data touches Stiko, and no new Stripe keys are needed.
- **Optional cancel reason.** The cancel dialog offers a short list of reasons and a comment box. Both
  can be skipped. The answer is saved on the Stripe subscription (`cancellation_details`), so it can be
  read in the Stripe dashboard. No new table.
- **Cancel takes effect at the end of the period.** The customer keeps Standard until the renewal date.
  This matches the existing portal configuration (`scripts/stripe-setup.mjs`, `subscription_cancel` at
  `at_period_end`).

## What maps and what doesn't

| Reference | Stiko |
|---|---|
| Plan / Seats / Next billing date / Plan invoice tiles | Plan, Usage (storage + projects), Next billing date, Next invoice. Stiko is priced per account, so there are no seats. |
| "Upgrade to Business" banner | Free: Upgrade to Standard. Standard monthly: Switch to yearly. Nothing above Standard. |
| AI Credits add-on | Dropped. Stiko has no add-ons. |
| Payment table (admin, card, expiry, Add card) | Billing email, card, expiry, Update card |
| Edit details | Edit billing details (name, email, address, tax ID) on Stripe's screen |
| Billing history (Upcoming/Paid, totals, download) | Same, from Stripe invoices |
| "All invoices" filter, "Send billing receipts" toggle | Dropped. Stripe's receipt emails are an account-wide setting. |
| (absent) | Cancel subscription / Resume |

## The page

`SettingsShell` with the Account rail, as today.

**Rule for every action on the page:** Update card, Edit, Cancel and Resume appear only when
`/api/billing/status` returns `action: 'manage'`. Upgrade appears only on `action: 'upgrade'`. With
billing switched off, the page is read-only: tiles, card and history still show, with no buttons.

Top to bottom:

### 1. Plan card

**Summary tiles**, in a 4-up row on desktop and 2×2 on narrow screens:

| Tile | Content |
|---|---|
| Plan | "Standard" with "(Yearly)" or "(Monthly)" in muted text. "Compare plans" links to `/pricing`. |
| Usage | The storage bar (`UsageMeters`) and the project count |
| Next billing date | The renewal date. While cancelling, the label reads "Ends on" instead. |
| Next invoice | The upcoming invoice's total, including tax and discounts. "—" if the preview failed. Never a guessed number. |

Free accounts and hand-granted Standard accounts see only Plan and Usage.

**One banner**, chosen by state (pure function `bannerFor`, tested):

| State | Banner |
|---|---|
| Free, billing on | **Upgrade to Standard**: "100 GB storage, unlimited projects and packages", with Monthly $20 and Yearly $18/mo buttons (existing `startCheckout`) |
| Standard monthly, not cancelling | **Switch to yearly**: "Save $24 a year", with a green "SAVE $24" tag on the banner edge like the reference's discount tag, and a Switch button (existing `startSwitchToYearly`) |
| Standard yearly, not cancelling | none |
| Cancelling | **Standard ends on 26 November 2027.** "After that you move to Free." Resume button |
| `past_due` | Red: **Your last payment failed.** "Update your card to keep Standard." Update card button. Takes precedence over every other banner. |
| Standard with no subscription (granted by hand) | Quiet note: "Standard, provided by Stiko. There's nothing to bill." |
| Billing off (`action: 'none'`) | none |

### 2. Payment method card

Shown only while a paying subscription exists (`active`, `trialing`, `past_due`).

- One row: card brand and "•••• 4242", "Expires 08/2028", and a "Default" chip. A Link wallet shows
  "Link · email". A bank account shows "Bank •••• 6789". Any other type shows its type name. If there is
  no payment method: "No card on file".
- Header action **Update card**: opens Stripe's card screen and returns here.
- A second row, **Billing details**: the Stripe customer's name and email, with an **Edit** action that
  opens Stripe's details screen (name, email, address, tax ID) and returns here.

### 3. Billing history card

Shown when the account has a Stripe customer, so a Free account that once paid still sees its invoices.

Columns: Date, Description, Status, Amount, and a download action.

- **The first row is the upcoming charge** (status "Upcoming", no download) while the subscription is
  paying and not cancelling.
- **Rows** come from Stripe invoices, newest first, 12 at a time, with a **Show more** button while
  Stripe has more. Drafts are hidden.
- **Description** comes from the invoice's lines and `billing_reason`:
  - "Standard · Monthly" or "Standard · Yearly" for a first charge or a renewal
  - "Switch to yearly (prorated)" for a plan change
  - "Standard" when nothing more specific can be read
- **Status:** `paid` shows Paid. `open` shows Due, with a **Pay** link to the hosted invoice. `void`
  shows Void, and `uncollectible` shows Unpaid.
- **Download** links to the invoice PDF. The hosted invoice page has the receipt.
- **Transaction ID:** under a paid row with a `payments` row, the Stiko transaction ID (`STK-…`) appears
  in small mono text, read from the `payments` table by `stripe_invoice_id` and scoped to the caller.
  This is for support.
- **Empty:** "No invoices yet."

### 4. Cancel subscription (DangerCard)

Shown while paying and not already cancelling.

The line reads "You'll keep Standard until 26 November 2027, then move to Free." It has a red-outlined
**Cancel subscription** button, which opens a `Modal` with:

1. **What happens:** "You keep Standard until 26 November 2027. Nothing is deleted."
2. **Usage against Free, only when over a Free limit:** "You have 7 projects and 14.2 GB. On Free you
   can't create projects or upload until you're under 2 projects and 2 GB." Projects over the limit and
   storage over the limit are named separately; only the limits that are exceeded are named. Numbers come
   from `/api/me/usage` (already loaded) and `PLANS.free`. The plan gates only refuse additions and
   delete nothing, so that line is accurate.
3. **Optional reason:** radio buttons for Too expensive (`too_expensive`), Missing a feature I need
   (`missing_features`), Switched to another tool (`switched_service`), My project ended / not using it
   (`unused`) and Something else (`other`), plus an optional comment of up to 500 characters.
4. **Buttons:** **Keep Standard** (default focus) and **Cancel subscription** (destructive).

When the cancel succeeds, the page reloads the overview and the Cancelling banner appears.

### States from returning to Stripe

When a Stripe screen returns to `/settings/billing?updated=card` or `?updated=details`, a short
confirmation line appears ("Card updated." / "Billing details updated."). The query string is then
removed with `history.replaceState`. The existing `useResetOnPageShow` clears a stuck "Opening…".

## Server

### New: `GET /api/billing/overview`

Gives everything the page needs in one request. Scoped to the caller's own `stripe_customer_id`. A user
with no customer gets `{ customer: false }` and makes no Stripe calls.

It is not gated by `BILLING_ENABLED`: like `/api/billing/receipt`, a payer can still read their own
history when billing is switched off. It does need `STRIPE_SECRET_KEY`; without it the response is
`{ customer: false }`. The page decides which **actions** to show from `/api/billing/status` (`action`),
as today, so the kill switch still hides every button.

Each Stripe call runs in parallel (`Promise.allSettled`) with a 3 s timeout and no retries, the same
bounds as `subscriptionSummary`. Each part fails on its own:

```ts
interface BillingOverview {
  customer: boolean;
  subscription: SubscriptionFacts | null;  // existing type; only for a paying subscription
  card: PaymentMethodSummary | null;       // { kind: 'card' | 'link' | 'bank' | 'other', label, expires: 'MM/YYYY' | null }
  details: { name: string | null; email: string | null } | null;
  upcoming: { amountCents: number; currency: string; date: string } | null;
  invoices: InvoiceRow[];                  // { id, date, description, status, amountCents, currency, pdfUrl, payUrl, transactionId }
  nextCursor: string | null;               // invoice id to pass as ?after=
  failed: Array<'subscription' | 'card' | 'upcoming' | 'invoices'>;
}
```

- **Subscription:** `subscriptions.retrieve(id, { expand: ['default_payment_method'] })`, only when
  the stored status is paying (the existing churned-user guard). It is mapped with the existing
  `summarizeSubscription`.
- **Card:** the subscription's `default_payment_method`, falling back to the customer's
  `invoice_settings.default_payment_method` (`customers.retrieve` with that expanded; this call also
  gives `details`). Checkout sets the subscription's default, and the portal's card update sets the
  customer's default. Which one wins after a card update must be verified in the sandbox (see Testing).
- **Upcoming:** `invoices.createPreview({ customer, subscription })`, only while paying and not
  cancelling. The date is the subscription's `renewsAt`.
- **Invoices:** `invoices.list({ customer, limit: 12 })` with drafts filtered out, then one SQL read of
  `payments` for those invoice IDs `AND user_id = caller`.

### New: `GET /api/billing/invoices?after=in_…`

The next page of invoice rows. It has the same scoping, the same mapping and the same `nextCursor`. An
`after` value that is not an `in_` ID is a 400. Stripe refuses a cursor from another customer, because
the list is filtered by the caller's customer.

### New: `POST /api/billing/cancel`

Body: `{ feedback?: 'too_expensive' | 'missing_features' | 'switched_service' | 'unused' | 'other', comment?: string }`.

1. Check auth, then `billingEnabled()` (404 if off).
2. Validate: an unknown `feedback` is a 400. The comment is trimmed, an empty comment is dropped, and
   more than 500 characters is a 400.
3. `getUserBilling`. With no customer or no subscription the response is 404.
4. **Re-read the live subscription.** If its customer is not the stored one, or it is not paying, the
   response is 404.
5. **Already cancelling** (`cancel_at_period_end` or `cancel_at`): return 200 with the current facts.
   The first reason is not overwritten.
6. `subscriptions.update(id, { cancel_at_period_end: true, cancellation_details: { feedback, comment } })`,
   sending only the fields that were given.
7. `syncSubscription(id)`. The plan and status don't change (the subscription is still `active`), but
   the stored copy stays in step.
8. `track('subscription_cancel_scheduled', { feedback })`. This goes nowhere until the PostHog keys are
   set, like every other event.
9. Return `summarizeSubscription(updated)`.

### New: `POST /api/billing/resume`

1. Check auth and `billingEnabled()`. Re-read the live subscription with the same ownership and paying
   checks as cancel.
2. A subscription that has already ended returns 404: "This subscription has ended. Upgrade to start a
   new one."
3. If it is not cancelling, return 200 with the current facts (idempotent).
4. Clear only the flag that is set: `{ cancel_at_period_end: false }`, or `{ cancel_at: '' }` if
   cancellation was scheduled for a date (for example from the Stripe dashboard).
5. Sync and return the facts.

### Changed: `POST /api/billing/portal`

- It takes an optional body `{ flow?: 'card' | 'details' }`. `card` maps to `flow_data.type:
  'payment_method_update'` and `details` maps to `'customer_update'`. Both use `after_completion`
  redirect to `/settings/billing?updated=card|details`.
- Any other value is a 400. With no body it opens the portal home, as today.
- `return_url` (the "back" link) changes from `/` to `/settings/billing`.
- `customer_update` is in stripe-node 23's flow types, but it has never been called. If Stripe refuses
  it, the route falls back to the portal home, so Edit still works.

### Changed: `POST /api/billing/switch-to-yearly`

It takes an optional body `{ from: 'settings' }`. With it, backing out of Stripe's confirm screen returns
to `/settings/billing` instead of `/pricing`. Completing it still goes through
`/api/billing/return?flow=switch` and on to the success screen, which records the prorated payment.

### Changed: entry points

- **Avatar menu (`BillingActions`):** "Manage billing" becomes a link to `/settings/billing`. For a Free
  user with history, "Billing history" is the same link.
- **Pricing page:** "Manage billing" links to `/settings/billing` instead of opening the portal.
- `openPortal()` stays in `components/billing/checkout.ts` and gains the `flow` argument.

## Code layout

- `lib/billingOverview.ts`: pure and tested. Stripe invoice → `InvoiceRow` (description, status),
  payment method → `PaymentMethodSummary`, `bannerFor(state)`, `isCancelFeedback`, comment validation,
  and the over-Free-limit sentence. It follows the node --test import rules (no `@/` alias; `lib/queries`
  only as `import type`).
- `lib/stripe.ts`: `billingOverview(user)` and `invoicePage(customerId, after)`, the I/O around the pure
  mappers.
- `app/api/billing/{overview,invoices,cancel,resume}/route.ts`: new routes.
- `components/billing/settings/`: `PlanSummary.tsx` (tiles + banner), `PaymentMethodCard.tsx`,
  `BillingHistory.tsx`, `CancelSubscription.tsx` (DangerCard + Modal).
- `app/settings/billing/page.tsx` becomes the composition: it fetches status, usage and overview, and
  holds the busy and error state.

Existing UI pieces are reused: `SettingsCard`, `DangerCard`, `Modal`, `Button`, `UsageMeters`, and the
`rounded-chip` / `tracking-label` tokens already on the page.

## Errors

- Overview failure (non-OK): the plan card renders from status and usage, as today, with "Billing
  details are unavailable right now. Try again in a moment." The other cards are hidden.
- A part listed in `failed`: that card shows one muted line ("Couldn't load your card." etc.). The other
  cards are unaffected.
- Action failure: the route's message appears inline next to the button. For cancel, it appears inside
  the dialog, which stays open.

## Rollback

- **No migration, no new env vars, and no Stripe dashboard change.** The portal configuration already
  enables `payment_method_update` and `customer_update`.
- **Kill switch:** `BILLING_ENABLED=false` hides every action, and cancel and resume return 404.
- **A cancel made by mistake** is undone with Resume until the renewal date.
- **Code:** `git revert -m 1 <merge> && git push origin main`.

## Testing

- **Unit (`node --test`):** every mapper and the banner selector, across every state in the banner
  table, invoice reasons and statuses, payment method kinds, feedback validation, and the over-limit
  sentence (projects only, storage only, both, neither).
- **Routes (PGlite + fake Stripe):** someone else's subscription (404), stored and live customer
  mismatch, billing off (404), cancel twice (one update, first reason kept), resume when not cancelling,
  resume after the end date (404), resume of a `cancel_at` subscription, a bad `after` cursor, `payments`
  rows from another user not leaking, and partial-failure `failed` lists.
- **Real Stripe sandbox:** `.env.local` holds a `sk_test_` key. Cancel and resume run against a real
  test subscription. The card and details portal flows are opened, to confirm `customer_update` is
  accepted and to see which default payment method the card update writes. The invoice list and the
  preview are read for a subscription that was switched from monthly to yearly.
- **Browser:** every banner state with stubbed fetches, at desktop and phone widths, plus the cancel
  dialog with and without the over-limit line.
- **Not verifiable before production:** the live account's real invoices and cards. After deploy, the
  user opens the page on a paying account.

## Not in this release

AI credits and add-ons, seats, a tier above Standard, a receipts toggle, an in-app card form (Stripe
Elements), the invoice filter, refunds shown on rows, a retention offer in the cancel dialog, and
emailing anyone on cancel.

## Changed during the build

- **Update card moves the card off the subscription first.** Stripe's portal card update sets only the
  customer's default card, but Checkout puts the card on the subscription, where it overrides the
  customer's. So `POST /api/billing/portal { flow: 'card' }` first runs `prepareCardUpdate`. It copies the
  subscription's card to the customer, then clears it from the subscription. The same card stays in use
  until the customer changes it, and after they change it, renewals and retries of a failed invoice use
  the new card. Verified in the sandbox. One side effect: a customer who changed their card through the
  old portal home (so the subscription was still charging the original card) has the customer default
  reset to the card actually being charged, until they complete the update.
- **Paying customers who reach Checkout** go to `/settings/billing` instead of the portal.
- **`customer_update` was accepted by Stripe**, so Edit details opens the details form directly. The
  fallback to the portal home has never fired.
- **Phone layout:** banners, payment rows, the cancel row (shared `DangerCard`) and the Modal footer wrap
  at 320–375px.

## Follow-ups, not built

- **"Pay now" in the payment-failed banner.** After a card update, the open invoice is paid only at
  Stripe's next Smart Retry. Today the invoice row's Pay link is the only immediate way to pay.
- **A test-clock proof** that a failed renewal retries onto the new card.
- **Resume for a past_due subscription that is also cancelling.** The red banner outranks the
  Cancelling banner.
- **Remove `hasBillingHistory`** from the status payload, which nothing reads now.
