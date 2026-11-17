---
title: 'Allow local LLM host'
type: 'bugfix'
ticket: ''
created: '2026-11-16'
status: 'built'
baseline_revision: 'db12147001db6f9a8c055b1264b2dec490556b89'
route: 'oneshot'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: [quick]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The deployment allowlist has `localhost` without a port, so the configured URL `http://localhost:11434` is rejected because the application compares the URL's host and port.

**Approach:** Add the exact host-and-port `localhost:11434` to `LLM_ALLOWED_HOSTS` in the local deployment environment file, preserving its existing entries.

</frozen-after-approval>

## Implementation Notes

Added `localhost:11434` to the ignored local `.deploy.env` allowlist, preserving its other entries. This matches the URL host-and-port checked by `localHostAllowed`; no application code or allowlist behavior changes were needed.

The change is local deployment configuration, so the running app must be restarted to load the updated environment.

Review: quick inspection.
Quick review found no significant issues.

## Verification

**Manual checks:**
- Confirm `.deploy.env` lists `localhost:11434` as a comma-separated host entry with no URL scheme and retains all existing entries.
