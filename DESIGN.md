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

<!-- impeccable:design-map -->
Name: Foyra
Colors: primary: accent #147d69; secondary: expense #db7559; tertiary: warning #d5b35c; neutral: ivory-ground #f5f7f3; primary: accent-tint #dcefe7; primary: hero-forest #234a46 (+2 more in the sidecar)
Fonts: Urbanist (title, section, kpi, body, label, micro)
Type ramp (px): display 36, title 30, kpi 32, title-sm 24, kpi-sm 28, figure 20, section 19, lead 18, body 15, small 14, label 13, micro 12; inputs 16 (iOS zoom). No size outside the ramp.
Spacing: tap 44px, card-padding 20px, page-gutter 32px
Radius: xs 4px, sm 8px, md 10px, lg 16px, pill 999px
North Star: "The Calm Ledger"
Rules:
- The Coral-Means-Out Rule. Terracotta marks money leaving or a limit exceeded, and nothing else.
- The Ink-On-Tint Rule. Text on a tint uses the `*-ink` token, never the fill color.
- The One Hero Rule. Only one Forest Hero card per screen.
- The Tabular Rule. `font-variant-numeric: tabular-nums` on `body`; amounts right-aligned in tables (`.num`).
- The 16px Input Rule. Form controls are 16px so iOS never zooms.
- The Flat-Until-Floating Rule. Shadow appears only on layers that float above the page.
Elevation:
- Card rest: 0 1px 2px rgba(38,63,64,.04), 0 1px 3px rgba(38,63,64,.03)
- Pop: 0 12px 32px -12px rgba(38,63,64,.22)
Don't:
- Don't add a second typeface, gradient text, glass cards, or neon glows; the earlier neon/spotlight/beam look was dropped on purpose.
- Don't put a label or eyebrow above page titles; the breadcrumb already carries the location.
- Don't use a colored side stripe thicker than 1px on cards or alerts.
- Don't reintroduce bank accounts or balances: "Available" is income minus recorded spending, never a bank balance.
- Don't use shadows on cards at rest, or square corners.
Do:
- Do use `var(--accent)` for every action and active state, and coral only for outflow or overspend.
- Do put amounts in tabular numerals, right-aligned in tables, never wrapped.
- Do pair tint backgrounds with their `*-ink` text and verify new pairs in `tokens.test.ts`.
- Do keep touch targets at 44px (`--tap`), including under a coarse pointer.
- Do use logical properties (`inline-start`, `padding-inline`) so Arabic RTL works.
- Do show an explicit empty state ("No transactions") instead of an invented chart or number.
Map: src/app/tokens.test.ts
Full: .impeccable/design-full.md (read a section when you need its detail)
