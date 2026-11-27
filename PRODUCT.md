# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Couples and families managing shared household money. One person (the admin) sets the instance up and creates the other members; everyone logs expenses, often from a phone, and the household reviews the month together. There is one household per instance, with ADMIN and MEMBER roles and no public sign-up.

## Product Purpose

Foyra lets a household plan a budget for a period of its choosing, record what actually happens by hand, compare the two, and split shared expenses fairly in proportion to each member's income. Success is a household that trusts the numbers and settles up without argument. An optional AI (Claude or a local model) produces reports and suggests a budget allocation.

## Positioning

No bank connection, ever. Everything is entered manually, "payé par" names a member rather than an account, and the "Available" figure is income minus recorded spending, never a bank balance. Nothing is paid or debited automatically. The product is also self-hosted (one Docker instance, one PostgreSQL database), so household data stays with the household.

## Operating Context

- Self-hosted via Docker Compose or the published GHCR image, usually behind an HTTPS proxy on a home server or VPS.
- Budgets have an opening and a closing date (calendar month, pay cycle, a trip), draft or approved, carried over from the previous budget or from templates.
- Recurring charges and loans have due items marked "paid" or "received"; loans are amortizable with prepayments.
- JSON import and export of the budget; daily AI reports run through a worker and a daily cron trigger.
- Installable as a PWA; mobile uses a bottom tab bar.

## Capabilities and Constraints

- Interface in English by default, with French and Arabic (right-to-left) selectable in Settings or on the sign-in page. Every new screen must work in all three, RTL included.
- Amounts in euros by default (currency and time zone are household settings, default Europe/Paris); stored as integer cents.
- Light and dark themes follow the system, with a manual toggle.
- Bank accounts were removed from the model on purpose; they are not to be reintroduced.
- Security posture: Argon2 passwords, server-side sessions, no public sign-up, distroless non-root image.
- Open: licensing and hosted/SaaS offering are undecided (MIT licensed, self-hosting only today).

## Brand Commitments

Name: Foyra ("foyer", household). Tone is plain, calm and trustworthy; copy names the action and the amount, and never creates urgency. The user's own palette and typeface decisions live in DESIGN.md.

## Evidence on Hand

- A working application with real flows: dashboard, budget, transactions, savings, loans, calendar, reports, settings, members.
- README.md and Foyra.md describe features, architecture and business rules.
- Seed data for audits is fictional (`security/seed-fake.mjs`). There are no customer testimonials, public users or benchmarks; none should be invented.

## Product Principles

1. **Manual and honest.** Show only figures computed from what the household recorded; never imply a bank balance, and show an explicit empty state rather than an invented number or chart.
2. **Shared by design.** Features assume several people with different incomes; fairness and clarity between members come before individual convenience.
3. **Plan, then compare.** Budgeted versus actual is the core loop; every screen should make the remainder obvious.
4. **Calm over urgent.** No dark patterns, no alarm theatre; flag late or overspent items plainly and give the next action.
5. **Private by default.** Nothing leaves the instance without the admin opting in (for example, AI providers).

## Accessibility & Inclusion

WCAG AA contrast on text, enforced by `src/app/tokens.test.ts`; 44px touch targets; keyboard focus visible; reduced motion respected. Three languages including RTL are a requirement, not an enhancement.
