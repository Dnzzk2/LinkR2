//! Cache invalidation for data that can change outside the current page.
//!
//! Structural changes (buckets, connections, vault session) can change every
//! usage/overview list, so they clear all three snapshot caches. Content
//! writes only change the object/usage numbers: the overview cache has to be
//! recomputed, while usage/metrics keep using the local overlay until
//! Cloudflare Analytics catches up.

/// Invalidate the composite /api/overview payload.
pub fn content_changed() {
    crate::overview::invalidate();
}

/// Invalidate overview, metrics, and usage snapshots after a structural change.
/// Does not touch quota reservations.
pub fn structural_changed() {
    crate::billing::invalidate();
    crate::overview::invalidate();
    crate::metrics::invalidate();
    crate::usage::invalidate_snapshots();
}

/// Clear data caches and quota reservations when the vault session resets.
pub fn session_reset() {
    crate::api::downloads::clear();
    crate::local_spaces::clear_observations();
    crate::billing::invalidate();
    crate::overview::invalidate();
    crate::metrics::invalidate();
    crate::usage::clear_cache();
}
