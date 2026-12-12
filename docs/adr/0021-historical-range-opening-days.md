# 0021 — Single-session measurements in historical ranges

Status: Proposed · November 29, 2026 · Accountable owner: data/product

## Decision

Sai requested that explicit owner date ranges show eligible measurements
starting at one session. Venue-wide totals keep their selected UTC period,
and the opening chart keeps its daily buckets. Dish rows use the portion of
that period within the approved production dish reporting cutover. Timing
for a full period that starts before the cutover remains unavailable. Every
rate still uses its original denominator, and missing evidence remains a gap.

The 2.5D Overview total uses canonical rendered-preview events with a
verified publication and dish revision. Current and previous totals each
require an entire eligible window after cutover. A total can show one
recorded preview. Range dish rows retain their existing metric set. A new
console requests the expanded summary so older open tabs stay compatible.

Owner authorization, publication and provenance checks, and explicit date
boundaries continue to apply. Range freshness remains unknown. The signed
report binds both the requested Overview dates and the effective dish dates.

## Disclosure and rollout

Exact aggregates and overlapping ranges can reveal that a single eligible
visit contributed, especially when the owner knows who visited. The requested
exception applies to authenticated owner range aggregates. Session IDs,
diner identifiers and internal cohort counts remain outside the response.
This follows the single-session product direction of ADR 0019 for a distinct
range report. Record the data and product approval for this additional scope.

Update the owner console before the API emits the broadened response. Reload
existing console tabs after release. Verify a one-session report, a week that
spans the dish cutover, a cross-restaurant denial and the signed questions
for each visible window. Keep source verification and the previous production
Worker available for rollback.
