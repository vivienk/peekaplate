# 0022 — Owner-reviewed estimated portion compositions

Status: Accepted for implementation scope, November 29, 2026; release acceptance pending.

## Context and authorization

The owner's explicit issue #301 implementation request authorizes automatic three-quarter normalization from a single dish photo, optional manually supplied same-serving references, and one approved composed asset throughout diner surfaces. It also explicitly selects a configurable provider with fallback when unavailable. This supersedes ADR 0004's prohibition on generated edible surfaces only for this reviewed, clearly estimated reference workflow. It does not authorize measured-size claims or unattended publication.

## Decision

Use one segmentation/composition pipeline for manual and generated references. Keep original captures, source/reference hashes and estimated-geometry provenance. Preview the actual layers before approving their manifest hash. Reuse private R2, current dish/photo approval and signed publication. Never treat missing normalization as successful full 2.5D. Preserve the original-photo fallback and legacy published cutouts.

## Consequences and verification

Generated unseen surfaces require owner review; they are not capture evidence, food facts or physical measurements. No original-photo calibration transfers to estimated geometry. Configured providers require durable idempotency and spend limits. Synthetic tests establish code behavior only; the real-photo, hosted mobile and production acceptance gates are recorded in [the implementation handoff](../unified-portion-composition.md).
