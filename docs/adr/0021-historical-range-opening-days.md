# 0021 — Venue-wide opening counts in historical ranges

Status: Proposed · November 29, 2026 · Accountable owner: data/product

## Decision

Sai requested removing the sparse UTC opening-day gate on venue-wide counts
in explicit Overview ranges. Once a selected or preceding period qualifies,
its total menu sessions, dish opens and existing UTC opening chart can include
days with fewer than ten opening sessions. A day with no measurable activity
remains a gap.

The exception is limited to venue-wide counts. Period totals still require
eligible cohorts, and protected dish and timing cohorts still suppress
complementary totals. Active time retains its small-day protection. Owner
authorization, publication and provenance checks, and the historical cutover
continue to apply. Freshness is still unknown for explicit ranges.

## Disclosure and rollout

Exact venue-wide opening buckets and overlapping approved ranges can reveal
that a small number of opening events occurred on a day. The chart can show
that exact venue-wide count directly. It exposes no sessions or diner IDs.
This is a narrow follow-up to the range restriction in ADR 0018.

Update the owner console before the API emits the broadened response so it can
validate one-opening chart buckets. Reload existing console tabs after release.
Verify an authorized report with a sparse UTC day in an otherwise eligible
week, and verify that a protected period still has gaps. Keep range source
verification and the previous production Worker available for rollback.
