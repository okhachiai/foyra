---
name: Foyra
description: Household budget app. Calm ivory ledger, one green voice, coral only for money going out.
colors:
  accent: "#147d69"
  accent-hover: "#106a59"
  accent-ink: "#0f6655"
  accent-tint: "#dcefe7"
  hero-forest: "#234a46"
  hero-muted: "#b9d2cb"
  ivory-ground: "#f5f7f3"
  sidebar-ground: "#f8faf7"
  surface: "#ffffff"
  surface-secondary: "#f0f3ef"
  border: "#e3e9e4"
  hairline: "#ecf0ec"
  track: "#e6ebe7"
  text: "#2f4747"
  heading: "#263f40"
  muted: "#536562"
  faint: "#5f6f6b"
  expense: "#db7559"
  expense-ink: "#a84a35"
  expense-tint: "#fbede8"
  warning: "#d5b35c"
  warning-ink: "#85620f"
  warning-tint: "#f8f1dd"
  info: "#6d99b2"
  info-ink: "#3a6680"
  info-tint: "#e6f0f5"
typography:
  title:
    fontFamily: "Urbanist, system-ui, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  section:
    fontFamily: "Urbanist, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  kpi:
    fontFamily: "Urbanist, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Urbanist, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 500
    lineHeight: 1.5
  label:
    fontFamily: "Urbanist, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.4
  micro:
    fontFamily: "Urbanist, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "0.08em"
rounded:
  xs: "4px"
  sm: "8px"
  md: "10px"
  lg: "16px"
  pill: "999px"
spacing:
  tap: "44px"
  card-padding: "20px"
  page-gutter: "32px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    padding: "8px 18px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.heading}"
    rounded: "{rounded.md}"
    height: "44px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.heading}"
    rounded: "{rounded.md}"
    padding: "10px 14px"
    height: "44px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "20px"
  card-hero:
    backgroundColor: "{colors.hero-forest}"
    textColor: "#ffffff"
    rounded: "{rounded.lg}"
    padding: "20px"
  badge-success:
    backgroundColor: "{colors.accent-tint}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.sm}"
  nav-item-active:
    backgroundColor: "{colors.accent-tint}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.md}"
    height: "44px"
---

# Design System: Foyra

## Overview

**Creative North Star: "The Calm Ledger"**

Foyra is a household's shared bookkeeping, not a trading screen. The ground is ivory with a green-grey cast, cards are white with a hairline border, and a single deep green speaks for every action and every active state. Terracotta coral appears only where money leaves: expenses, overspent lines, late payments. Nothing flashes, nothing urges; the interface reads like a tidy ledger that two people can open at the end of a month and trust.

Density is airy but information-first: KPI cards, a cash-flow chart, envelope progress bars and a transaction table share one grid and one set of radii. The app is Operate-mode: scanability and consistency outrank expression, so personality lives in the palette discipline, the single rounded geometric typeface, and tabular numerals everywhere money appears. Light is the default; dark follows the system (or the topbar toggle) with the same hue family, never inverted greys.

**Key Characteristics:**
- Ivory ground, white hairline cards, one green accent, coral reserved for outflow.
- Urbanist only, tabular numerals on every figure.
- Flat by default; shadow only on floating layers.
- 44px touch targets; every text/background pair is contrast-tested in `src/app/tokens.test.ts`.
- English, French and Arabic (RTL) are first-class: logical properties, charts forced LTR.

## Colors

A restrained green-and-ivory palette with coral as the single warm counterweight. Pairs, not single colors, are the unit: every `*-ink` is text on its matching `*-tint`.

### Primary
- **Ledger Green** (#147d69): buttons, links, active state, income, positive deltas. ~5:1 on white. Fills only; for text on tinted green use Ledger Ink.
- **Ledger Ink** (#0f6655): green text on `accent-tint` (active nav, success badges). The accent itself is only 4.2:1 there.
- **Mint Tint** (#dcefe7): soft green backgrounds (active nav, income icons, success alerts).
- **Forest Hero** (#234a46): the one hero KPI card and the sign-in brand panel; text on it is white, secondary text Frost (#b9d2cb).

### Secondary
- **Terracotta** (#db7559): expense fills, bars, chart series, late-payment edge. Never body text.
- **Terracotta Ink** (#a84a35): expense text and overspent amounts (`--neg`).
- **Blush** (#fbede8): expense and danger backgrounds.

### Tertiary
- **Ochre** (#d5b35c) with **Ochre Ink** (#85620f) and **Wheat** (#f8f1dd): upcoming / warning states.
- **Slate Blue** (#6d99b2) with **Slate Ink** (#3a6680) and **Mist** (#e6f0f5): savings and informational accents.

### Neutral
- **Ivory Ground** (#f5f7f3): page background. **Sidebar Ground** (#f8faf7): sidebar.
- **Paper** (#ffffff): cards. **Sage Wash** (#f0f3ef): hover rows, table headers, date tiles.
- **Border** (#e3e9e4) and **Hairline** (#ecf0ec): card edges and row dividers.
- **Deep Teal Ink** (#263f40) headings and figures; **Body Teal** (#2f4747) text; **Muted** (#536562); **Faint** (#5f6f6b, smallest allowed text, still ≥4.5:1 on Sage Wash).

### Named Rules
**The Coral-Means-Out Rule.** Terracotta marks money leaving or a limit exceeded, and nothing else. A decorative coral breaks the ledger's one semantic.
**The Ink-On-Tint Rule.** Text on a tint uses the `*-ink` token, never the fill color. If a new pair is added, add its contrast to `tokens.test.ts`.
**The One Hero Rule.** Only one Forest Hero card per screen.

## Typography

**Display / Body / Label Font:** Urbanist (with system-ui, -apple-system, "Segoe UI", Roboto)

**Character:** Rounded geometric sans, friendly without being playful; the only face in the product. Hierarchy comes from weight and size steps, not from a second family.

### Hierarchy
- **Title** (700, 1.875rem / 30px, 1.2): page `h1`. 1.5rem on mobile.
- **Section** (700, 1.1875rem, 1.3): card and section headings.
- **KPI** (700, 2rem, 1.1, -0.02em): headline money figures, never wrapped.
- **Body** (500, 0.9375rem / 15px, 1.5): default text.
- **Label** (600, 0.8125rem, 1.4): field labels, notes, breadcrumbs.
- **Intermediate steps:** display 2.25rem, title-sm 1.5rem, kpi-sm 1.75rem, figure 1.25rem, lead 1.125rem, small 0.875rem. Every font-size in `globals.css` is a `var(--text-*)` token; the only literal is the 16px form-control size.
- **Micro** (700, 0.75rem, 0.08em, uppercase): table headers, sidebar group titles, weekday heads.

### Named Rules
**The Tabular Rule.** `font-variant-numeric: tabular-nums` on `body`; amounts right-aligned in tables (`.num`).
**The 16px Input Rule.** Form controls are 16px so iOS never zooms.

## Layout

Operate shell: a 15rem sticky sidebar (brand, grouped nav, current-budget widget, settings and sign-out) beside a column with a breadcrumb topbar and the content. Content runs full width with 2rem gutters (1rem on mobile); only forms are capped at 40rem. Below 48rem the sidebar disappears for a sticky blurred topbar and a five-slot bottom tab bar with a "More" popover, honoring safe-area insets.

Dashboard grid: four equal KPI cards (2×2 under 80rem, one column on phones), then analysis in a 55/23/22 split at 96rem and up (stacked below), then activity 60/40. Gaps are 1rem; card padding 1.25–1.5rem. Page headers hold the title and subtitle left, actions right (full width under the title on mobile). Detail pages show a small back link above the title instead of a label; the breadcrumb already says where you are.

## Elevation & Depth

Flat and tonal. Depth is conveyed by a white card on an ivory ground and a 1px hairline border, not by shadow.

### Shadow Vocabulary
- **Card rest** (`0 1px 2px rgba(38,63,64,.04), 0 1px 3px rgba(38,63,64,.03)`): barely perceptible; in dark mode a 1px inner highlight instead.
- **Pop** (`0 12px 32px -12px rgba(38,63,64,.22)`): dialogs, chart tooltips, floating menus only.

### Named Rules
**The Flat-Until-Floating Rule.** Shadow appears only on layers that float above the page. Cards never gain a heavier shadow on hover; they change border or background.

## Shapes

Soft-cornered rectangles, no pills for controls. Cards 16px, buttons, fields and menu items 10px, badges and tiles 8px, progress bars 4px. Pill (999px) is reserved for avatars, count bubbles and delta chips. Icons are drawn from one stroke family at 16–18px. Sparklines and charts clip to a 10px frame.

## Components

### Buttons
- **Shape:** 10px radius, 44px minimum height.
- **Primary:** Ledger Green fill, white text, 8px × 18px padding, weight 600.
- **Hover / Focus:** darkens to #106a59; 0.98 scale on press; focus is a 2px green outline offset 2px (white on hero cards).
- **Secondary:** white with border, heading-colored text. **Ghost:** transparent, muted text, Sage Wash on hover. **Danger:** coral-ink outline, solid variant only inside the confirm dialog.
- **Loading:** a spinner replaces nothing; it prefixes the label while the form is busy (slow pulse under reduced motion).

### Cards / Containers
- **Corner Style:** 16px. **Background:** Paper on Ivory; Forest Hero for the lead KPI.
- **Border:** 1px Border; alert cards take a coral-tinted border, danger zones likewise.
- **Internal Padding:** 20px (24px from 640px), tables run nearly edge to edge.

### Inputs / Fields
- **Style:** white, 1px Border, 10px radius, 44px tall, 16px text.
- **Focus:** border turns green with a 3px translucent green ring.
- **Error / Disabled:** border turns Terracotta Ink with a coral ring; disabled sits on Sage Wash in muted text. Errors name the problem under the field.

### Navigation
- **Sidebar:** 44px rows, muted text; hover on Sage Wash; active is Mint Tint with Ledger Ink text and a 3px green bar outside the left edge. Group titles are micro uppercase. A due-payments count bubble sits on Calendar.
- **Topbar:** breadcrumb (household › page), contextual "Transaction" quick-add, language select, theme toggle, avatar chip.
- **Mobile:** bottom tab bar (Home, Budget, Transactions, Calendar, More), active tab gets a Mint pill behind its icon; More is a native popover.
- **Settings:** underlined sub-tabs, horizontally scrollable on phones.

### Badges and progress
Status badges are 8px-radius tint-and-ink pairs with an optional dot (Paid green, Upcoming ochre, Late coral, Shared green, Personal muted). Progress bars are 8px high on Track, filled green, coral when over.

### Budget envelope rows (signature)
A label with actual / planned on one line, a progress bar, and the remainder right-aligned beneath. The same pattern serves spending lines and savings months, so every "how much is left" reads identically.

## Do's and Don'ts

### Do:
- **Do** use `var(--accent)` for every action and active state, and coral only for outflow or overspend.
- **Do** put amounts in tabular numerals, right-aligned in tables, never wrapped.
- **Do** pair tint backgrounds with their `*-ink` text and verify new pairs in `tokens.test.ts`.
- **Do** keep touch targets at 44px (`--tap`), including under a coarse pointer.
- **Do** use logical properties (`inline-start`, `padding-inline`) so Arabic RTL works.
- **Do** show an explicit empty state ("No transactions") instead of an invented chart or number.

### Don't:
- **Don't** add a second typeface, gradient text, glass cards, or neon glows; the earlier neon/spotlight/beam look was dropped on purpose.
- **Don't** put a label or eyebrow above page titles; the breadcrumb already carries the location.
- **Don't** use a colored side stripe thicker than 1px on cards or alerts. The only 3px bars are the active-nav marker and the late-payment edge, and both sit outside the box.
- **Don't** reintroduce bank accounts or balances: "Available" is income minus recorded spending, never a bank balance.
- **Don't** use shadows on cards at rest, or square corners.
