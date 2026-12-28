//! Global, shared bandwidth limiter for the transfer engine.
//!
//! A single [`RateLimiter`] is held by the [`TransferManager`](super::TransferManager)
//! and shared by every active copy. Each copy loop calls [`RateLimiter::acquire`]
//! for the bytes it is about to write, so the *aggregate* throughput across all
//! concurrent transfers stays under the configured cap.
//!
//! The arithmetic lives in [`TokenBucket`], a pure (time-free) struct that is
//! unit-tested on its own: given a rate, a burst capacity and an elapsed time it
//! decides how many bytes may pass, never going negative and never exceeding the
//! burst cap. The async wrapper adds the clock, a mutex and cancellation.
//!
//! A rate of `0` means *unlimited*: the limiter marks itself inactive and
//! [`acquire`](RateLimiter::acquire) returns immediately on a relaxed atomic
//! load, so the fast path has no lock and no clock read.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use super::Control;
use crate::error::{AppError, AppResult};

/// How much of the cap may accumulate as a burst, expressed in seconds of
/// throughput. A small window keeps latency low while smoothing out the
/// per-chunk granularity; 0.25 s means a freshly idle link can emit up to a
/// quarter-second's worth of bytes at once before being throttled.
const BURST_SECS: f64 = 0.25;

/// The burst capacity never drops below this many bytes, so a single transfer
/// chunk (`super::CHUNK`) can always pass even when the cap is tiny. Without
/// this floor a chunk larger than the capacity could never be granted and the
/// transfer would stall forever.
const MIN_CAPACITY: f64 = (super::CHUNK * 2) as f64;

/// Longest a single `acquire` ever sleeps before re-checking. Caps wake-up
/// latency even if a wake-up is missed; cancellation is handled separately via
/// the control channel, so this is only a safety net.
const MAX_SLEEP: Duration = Duration::from_millis(100);

/// Pure token-bucket arithmetic — no clock, no I/O, fully deterministic.
///
/// Tokens are measured in bytes. [`refill`](Self::refill) adds `rate *
/// elapsed_secs` tokens (clamped to the capacity) and [`take`](Self::take)
/// removes them when enough are available, otherwise reporting how long to wait.
#[derive(Debug, Clone, Copy)]
pub(crate) struct TokenBucket {
    /// Fill rate in bytes per second. `0` (or negative) means unlimited.
    rate: f64,
    /// Maximum tokens that can accumulate (burst cap), in bytes.
    capacity: f64,
    /// Currently available tokens, in bytes. Always within `0..=capacity`.
    tokens: f64,
}

impl TokenBucket {
    /// A bucket for `rate` bytes/second, starting full (a burst is allowed
    /// immediately). `rate <= 0` is an unlimited bucket.
    pub(crate) fn new(rate: f64) -> Self {
        let capacity = Self::capacity_for(rate);
        Self { rate, capacity, tokens: capacity }
    }

    /// Burst capacity for a given rate: `BURST_SECS` worth of bytes, but never
    /// below `MIN_CAPACITY` so any single chunk can pass.
    fn capacity_for(rate: f64) -> f64 {
        if rate <= 0.0 {
            MIN_CAPACITY
        } else {
            (rate * BURST_SECS).max(MIN_CAPACITY)
        }
    }

    /// Whether this bucket enforces a limit at all.
    pub(crate) fn is_limited(&self) -> bool {
        self.rate > 0.0
    }

    #[cfg(test)]
    pub(crate) fn rate(&self) -> f64 {
        self.rate
    }

    #[cfg(test)]
    pub(crate) fn capacity(&self) -> f64 {
        self.capacity
    }

    #[cfg(test)]
    pub(crate) fn tokens(&self) -> f64 {
        self.tokens
    }

    /// Adds `rate * elapsed_secs` tokens, clamped to the capacity. A no-op for
    /// an unlimited bucket or non-positive elapsed time. Tokens never go
    /// negative and never exceed the capacity.
    pub(crate) fn refill(&mut self, elapsed_secs: f64) {
        if self.rate <= 0.0 || elapsed_secs <= 0.0 {
            return;
        }
        self.tokens = (self.tokens + self.rate * elapsed_secs).min(self.capacity);
        if self.tokens < 0.0 {
            self.tokens = 0.0;
        }
    }

    /// Tries to remove `n` tokens.
    ///
    /// * Unlimited bucket → always `Ok(())`.
    /// * Enough tokens → removes them, returns `Ok(())`.
    /// * Not enough → removes nothing, returns `Err(wait_secs)`, the time until
    ///   enough tokens will have refilled (based on the current deficit and
    ///   rate). The request is capped at the capacity so a chunk larger than the
    ///   burst cap still becomes grantable once the bucket is full, rather than
    ///   waiting forever.
    pub(crate) fn take(&mut self, n: f64) -> Result<(), f64> {
        if self.rate <= 0.0 {
            return Ok(());
        }
        let need = n.max(0.0).min(self.capacity);
        if self.tokens >= need {
            self.tokens -= need;
            Ok(())
        } else {
            let deficit = need - self.tokens;
            Err(deficit / self.rate)
        }
    }
}

/// Shared, cancellable bandwidth limiter wrapping a [`TokenBucket`] with a clock.
///
/// Cloneable and cheap to share (`Arc`-friendly internals). A single instance is
/// shared by all transfers so the cap applies to their combined throughput.
pub(crate) struct RateLimiter {
    /// `(bucket, last_refill_instant)` behind a std mutex — held only for the
    /// brief arithmetic, never across an `.await`.
    inner: Mutex<(TokenBucket, Instant)>,
    /// Fast-path flag: `false` means unlimited, so `acquire` returns without
    /// touching the mutex or the clock.
    active: AtomicBool,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

impl RateLimiter {
    /// A limiter that starts unlimited (no cap).
    pub(crate) fn new() -> Self {
        Self { inner: Mutex::new((TokenBucket::new(0.0), Instant::now())), active: AtomicBool::new(false) }
    }

    /// Sets the aggregate cap in bytes/second (`0` = unlimited).
    ///
    /// Idempotent: when the rate is unchanged this is a no-op, so the periodic
    /// refresh on every scheduled job does NOT keep resetting the shared bucket
    /// (which would hand each job a fresh burst and defeat the aggregate cap).
    /// When the rate actually changes it rebuilds the bucket and resets the clock
    /// so an idle period before the change does not translate into a huge instant
    /// burst. Takes effect for the next `acquire`, so in-flight waits re-evaluate
    /// against the new rate.
    pub(crate) fn set_rate(&self, bytes_per_sec: u64) {
        let rate = bytes_per_sec as f64;
        let mut g = self.inner.lock().unwrap();
        if g.0.rate == rate {
            return;
        }
        g.0 = TokenBucket::new(rate);
        g.1 = Instant::now();
        drop(g);
        self.active.store(rate > 0.0, Ordering::Relaxed);
    }

    /// Current cap in bytes/second (`0` = unlimited). Mainly for tests.
    #[cfg(test)]
    pub(crate) fn rate(&self) -> u64 {
        self.inner.lock().unwrap().0.rate() as u64
    }

    /// Blocks until `n` bytes may be sent, then returns. When unlimited this is
    /// a single relaxed atomic load and an immediate return (true no-op).
    ///
    /// Stays responsive to pause/cancel: the wait is a `select!` on a short
    /// sleep and the control channel, so a `Cancel` returns
    /// [`AppError::Cancelled`] at once and a `Pause` parks until resumed. Never
    /// blocks forever — the bucket always refills at a positive rate, so the
    /// required wait is finite, and the sleep is capped at [`MAX_SLEEP`].
    pub(crate) async fn acquire(&self, n: u64, ctl: &mut watch::Receiver<Control>) -> AppResult<()> {
        if !self.active.load(Ordering::Relaxed) {
            return Ok(());
        }
        let n = n as f64;
        loop {
            // Honour a pending pause/cancel before waiting on tokens. Copy the
            // value out so the watch guard is not held across the await below.
            let control = *ctl.borrow();
            match control {
                Control::Cancel => return Err(AppError::Cancelled),
                Control::Pause => {
                    super::check_control(ctl).await?;
                    continue;
                }
                Control::Run => {}
            }

            let wait = {
                let mut g = self.inner.lock().unwrap();
                let (bucket, last) = &mut *g;
                if !bucket.is_limited() {
                    return Ok(());
                }
                let now = Instant::now();
                let elapsed = now.saturating_duration_since(*last).as_secs_f64();
                bucket.refill(elapsed);
                *last = now;
                match bucket.take(n) {
                    Ok(()) => return Ok(()),
                    Err(secs) => secs,
                }
            };

            let dur = Duration::from_secs_f64(wait.max(0.0)).min(MAX_SLEEP);
            tokio::select! {
                _ = tokio::time::sleep(dur) => {}
                changed = ctl.changed() => {
                    if changed.is_err() {
                        return Err(AppError::Cancelled);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unlimited_bucket_is_passthrough() {
        let mut b = TokenBucket::new(0.0);
        assert!(!b.is_limited());
        // Any take succeeds without consuming (there is nothing to consume).
        assert_eq!(b.take(1_000_000.0), Ok(()));
        assert_eq!(b.take(f64::from(u32::MAX)), Ok(()));
        // Refill is a no-op.
        let before = b.tokens();
        b.refill(1000.0);
        assert_eq!(b.tokens(), before);
    }

    #[test]
    fn refill_accumulates_and_clamps_to_capacity() {
        // 1000 B/s, capacity = max(1000*0.25, MIN) = MIN_CAPACITY (large).
        let mut b = TokenBucket { rate: 1000.0, capacity: 1000.0, tokens: 0.0 };
        b.refill(0.5);
        assert!((b.tokens() - 500.0).abs() < 1e-9, "half a second => 500 tokens, got {}", b.tokens());
        // Refilling well past capacity clamps.
        b.refill(100.0);
        assert_eq!(b.tokens(), 1000.0);
        // Never exceeds capacity even with more time.
        b.refill(100.0);
        assert_eq!(b.tokens(), 1000.0);
    }

    #[test]
    fn refill_ignores_non_positive_elapsed() {
        let mut b = TokenBucket { rate: 1000.0, capacity: 1000.0, tokens: 100.0 };
        b.refill(0.0);
        assert_eq!(b.tokens(), 100.0);
        b.refill(-5.0);
        assert_eq!(b.tokens(), 100.0);
    }

    #[test]
    fn take_consumes_or_reports_wait_and_never_negative() {
        let mut b = TokenBucket { rate: 1000.0, capacity: 2000.0, tokens: 500.0 };
        // Enough tokens: consumed exactly.
        assert_eq!(b.take(400.0), Ok(()));
        assert!((b.tokens() - 100.0).abs() < 1e-9);
        // Not enough: nothing consumed, wait reflects the deficit / rate.
        match b.take(600.0) {
            Err(secs) => {
                // deficit = 600 - 100 = 500 tokens; at 1000 B/s => 0.5 s.
                assert!((secs - 0.5).abs() < 1e-9, "got {secs}");
            }
            Ok(()) => panic!("should not have had enough tokens"),
        }
        // Tokens unchanged by the failed take, still non-negative.
        assert!((b.tokens() - 100.0).abs() < 1e-9);
        assert!(b.tokens() >= 0.0);
    }

    #[test]
    fn take_larger_than_capacity_is_grantable_once_full() {
        // A request bigger than the burst cap must not deadlock: once the bucket
        // is full it is granted (clamped to capacity).
        let mut b = TokenBucket { rate: 1000.0, capacity: 500.0, tokens: 500.0 };
        assert_eq!(b.take(10_000.0), Ok(()));
        assert_eq!(b.tokens(), 0.0);
    }

    #[test]
    fn never_exceeds_cap_over_a_window() {
        // Simulate a window at 100 ms steps, draining greedily in 1 KiB takes.
        // Total granted must not exceed rate*window + the initial burst, and
        // should be close to the theoretical throughput (not far under).
        let rate = 1_000_000.0; // 1 MB/s
        let cap = TokenBucket::new(rate).capacity();
        let step = 0.1;
        let steps = 20; // 2 seconds
        let mut b = TokenBucket::new(rate);
        let mut taken = 0.0;
        for _ in 0..steps {
            b.refill(step);
            while b.tokens() >= 1024.0 {
                assert_eq!(b.take(1024.0), Ok(()));
                taken += 1024.0;
            }
        }
        let window = step * steps as f64;
        let upper = rate * window + cap + 1024.0;
        assert!(taken <= upper, "taken {taken} exceeded cap {upper}");
        assert!(taken >= rate * window * 0.5, "throughput suspiciously low: {taken}");
    }

    #[tokio::test]
    async fn disabled_limiter_acquire_is_noop() {
        let rl = RateLimiter::new();
        let (_tx, mut rx) = watch::channel(Control::Run);
        let start = Instant::now();
        for _ in 0..1000 {
            rl.acquire(1_000_000, &mut rx).await.unwrap();
        }
        assert!(start.elapsed() < Duration::from_millis(200), "unlimited acquire must be instant");
        assert_eq!(rl.rate(), 0);
    }

    #[tokio::test]
    async fn active_limiter_bounds_aggregate_throughput() {
        // Sending 2 MB through a 2 MB/s cap in chunk-sized acquires must take on
        // the order of ~0.75 s (after the initial burst). A single acquire never
        // waits more than the burst window by design, so the delay accrues across
        // chunks — which is exactly what a real transfer loop does.
        let rl = RateLimiter::new();
        rl.set_rate(2_000_000); // 2 MB/s
        assert_eq!(rl.rate(), 2_000_000);
        let (_tx, mut rx) = watch::channel(Control::Run);
        let total: u64 = 2_000_000;
        let chunk: u64 = 256 * 1024;
        let start = Instant::now();
        let mut sent = 0;
        while sent < total {
            let n = chunk.min(total - sent);
            rl.acquire(n, &mut rx).await.unwrap();
            sent += n;
        }
        let elapsed = start.elapsed();
        assert!(elapsed >= Duration::from_millis(300), "throughput not capped, got {elapsed:?}");
    }

    #[tokio::test]
    async fn same_rate_set_rate_does_not_reset_the_bucket() {
        // Re-applying the same rate (as the per-job refresh does) must not hand
        // out a fresh burst, otherwise the aggregate cap would be meaningless.
        let rl = RateLimiter::new();
        rl.set_rate(1_000_000);
        let (_tx, mut rx) = watch::channel(Control::Run);
        rl.acquire(super::MIN_CAPACITY as u64, &mut rx).await.unwrap(); // drain the burst
        rl.set_rate(1_000_000); // unchanged: must be a no-op
        let start = Instant::now();
        rl.acquire(super::MIN_CAPACITY as u64, &mut rx).await.unwrap();
        assert!(start.elapsed() >= Duration::from_millis(50), "same-rate set_rate must not refill the bucket");
    }

    #[tokio::test]
    async fn acquire_returns_cancelled_promptly() {
        let rl = RateLimiter::new();
        rl.set_rate(1); // 1 B/s: once the burst is drained, a request blocks ~forever
        let (tx, mut rx) = watch::channel(Control::Run);
        let handle = tokio::spawn(async move {
            // Drain the initial burst so the next acquire actually blocks.
            rl.acquire(super::MIN_CAPACITY as u64, &mut rx).await.unwrap();
            rl.acquire(super::MIN_CAPACITY as u64, &mut rx).await
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        tx.send(Control::Cancel).unwrap();
        let res = tokio::time::timeout(Duration::from_secs(2), handle).await.unwrap().unwrap();
        assert!(matches!(res, Err(AppError::Cancelled)), "cancel must unblock acquire, got {res:?}");
    }
}
