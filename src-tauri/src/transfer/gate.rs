//! Dynamic concurrency gate for the transfer scheduler.
//!
//! Replaces the old fixed `Semaphore`: the number of copy jobs allowed to run at
//! once can change at runtime (from the `transfer.maxConcurrent` setting)
//! without disturbing jobs already in flight. Each job calls
//! [`ConcurrencyGate::acquire`] before it starts and holds the returned
//! [`GatePermit`] for its lifetime; dropping the permit frees the slot and wakes
//! a waiter.
//!
//! Lowering the limit only affects *new* scheduling — jobs that already hold a
//! permit keep running until they finish; the next waiters simply see a smaller
//! limit. Raising the limit immediately wakes parked waiters so the freed slots
//! are taken up at once.

use std::sync::Arc;
use std::sync::Mutex;

use tokio::sync::Notify;

struct GateState {
    /// Maximum jobs allowed to run concurrently (always `>= 1`).
    limit: usize,
    /// Jobs currently holding a permit.
    running: usize,
}

/// A runtime-adjustable concurrency limiter.
pub struct ConcurrencyGate {
    state: Mutex<GateState>,
    notify: Notify,
}

impl ConcurrencyGate {
    /// Creates a gate allowing `limit` concurrent permits (clamped to at least 1).
    pub fn new(limit: usize) -> Self {
        Self { state: Mutex::new(GateState { limit: limit.max(1), running: 0 }), notify: Notify::new() }
    }

    /// Changes the concurrency limit (clamped to at least 1). Raising it wakes
    /// parked waiters so the extra slots are used immediately; lowering it leaves
    /// running jobs alone and just tightens future admission.
    pub fn set_limit(&self, limit: usize) {
        let limit = limit.max(1);
        let increased = {
            let mut st = self.state.lock().unwrap();
            let increased = limit > st.limit;
            st.limit = limit;
            increased
        };
        if increased {
            self.notify.notify_waiters();
        }
    }

    /// The current limit.
    #[cfg(test)]
    pub fn limit(&self) -> usize {
        self.state.lock().unwrap().limit
    }

    /// The number of permits currently held.
    #[cfg(test)]
    pub fn running(&self) -> usize {
        self.state.lock().unwrap().running
    }

    /// Waits until a slot is free, then takes it. The slot is held until the
    /// returned [`GatePermit`] is dropped.
    ///
    /// Uses the lost-wake-up-safe `Notified` pattern: interest is registered
    /// (`enable`) *before* the condition is checked, so a wake-up that races the
    /// check is never missed.
    pub async fn acquire(self: &Arc<Self>) -> GatePermit {
        let notified = self.notify.notified();
        tokio::pin!(notified);
        loop {
            notified.as_mut().enable();
            {
                let mut st = self.state.lock().unwrap();
                if st.running < st.limit {
                    st.running += 1;
                    return GatePermit { gate: self.clone() };
                }
            }
            notified.as_mut().await;
            notified.set(self.notify.notified());
        }
    }
}

/// A held concurrency slot. Releases it on drop and wakes a waiter.
pub struct GatePermit {
    gate: Arc<ConcurrencyGate>,
}

impl Drop for GatePermit {
    fn drop(&mut self) {
        {
            let mut st = self.gate.state.lock().unwrap();
            st.running = st.running.saturating_sub(1);
        }
        // Wake all parked waiters; each re-checks the limit and at most `limit`
        // of them succeed, the rest park again.
        self.gate.notify.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn never_admits_more_than_the_limit() {
        let g = Arc::new(ConcurrencyGate::new(2));
        let p1 = g.acquire().await;
        let p2 = g.acquire().await;
        assert_eq!(g.running(), 2);

        // A third acquire must not resolve while both slots are taken.
        let g3 = g.clone();
        let mut fut = tokio::spawn(async move { g3.acquire().await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!fut.is_finished(), "third job must wait for a free slot");

        // Free one slot: the waiter now gets in, still at most 2 running.
        drop(p1);
        let p3 = (&mut fut).await.unwrap();
        assert_eq!(g.running(), 2);

        drop(p2);
        drop(p3);
        assert_eq!(g.running(), 0);
    }

    #[tokio::test]
    async fn raising_the_limit_wakes_a_waiter() {
        let g = Arc::new(ConcurrencyGate::new(1));
        let _p1 = g.acquire().await;
        assert_eq!(g.running(), 1);

        let g2 = g.clone();
        let fut = tokio::spawn(async move { g2.acquire().await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!fut.is_finished(), "second job must wait at limit 1");

        // Raising the limit must let the parked waiter proceed without any slot
        // being freed.
        g.set_limit(2);
        let _p2 = tokio::time::timeout(Duration::from_secs(1), fut)
            .await
            .expect("raising the limit should wake the waiter")
            .unwrap();
        assert_eq!(g.running(), 2);
    }

    #[tokio::test]
    async fn lowering_the_limit_leaves_running_jobs_alone() {
        let g = Arc::new(ConcurrencyGate::new(3));
        let p1 = g.acquire().await;
        let p2 = g.acquire().await;
        assert_eq!(g.running(), 2);

        // Tighten below the current running count: in-flight jobs continue.
        g.set_limit(1);
        assert_eq!(g.running(), 2);
        assert_eq!(g.limit(), 1);

        // No new job may start until running drops below the new limit.
        let g3 = g.clone();
        let fut = tokio::spawn(async move { g3.acquire().await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!fut.is_finished());

        drop(p1); // running -> 1, still == limit, waiter stays parked
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!fut.is_finished(), "still at the lowered limit");

        drop(p2); // running -> 0, now a slot is free
        let _p = tokio::time::timeout(Duration::from_secs(1), fut).await.unwrap().unwrap();
        assert_eq!(g.running(), 1);
    }

    #[test]
    fn limit_is_clamped_to_at_least_one() {
        let g = ConcurrencyGate::new(0);
        assert_eq!(g.limit(), 1);
        g.set_limit(0);
        assert_eq!(g.limit(), 1);
    }
}
