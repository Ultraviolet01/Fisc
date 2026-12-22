//! Value-at-risk check shared by the zkVM guest and the host.
//!
//! The same code runs inside RISC Zero (where it is proven) and on the host
//! (to predict the answer and refuse early). Everything is integer maths so
//! the guest, the host and the Soroban contract agree to the last byte.
#![no_std]
extern crate alloc;
use alloc::vec::Vec;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// One Reflector price as the risk gate recorded it on chain.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Point {
    pub ts: u64,
    /// Reflector price, 14 decimals.
    pub price: i128,
}

/// What the prover is asked to show.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Input {
    pub points: Vec<Point>,
    /// The amount to invest, in the token's 7 decimals.
    pub amount: i128,
    /// Largest loss allowed, in basis points of `amount`.
    pub limit_bps: u32,
    /// Returns are measured over this many recorded intervals.
    pub lag: u32,
}

/// Confidence of the VaR: the loss is exceeded in at most 5% of past windows.
pub const TAIL_PCT: usize = 5;
pub const JOURNAL_LEN: usize = 32 + 16 + 4 + 4 + 16;

/// The window hash the contract computes over its stored prices:
/// sha256 of every (ts as u64 BE, price as i128 BE), oldest first.
pub fn window_hash(points: &[Point]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in points {
        h.update(p.ts.to_be_bytes());
        h.update(p.price.to_be_bytes());
    }
    h.finalize().into()
}

#[derive(Debug, PartialEq, Eq)]
pub enum RiskError {
    TooFewPoints,
    BadPrice,
    BadAmount,
    OverLimit { var: i128, limit: i128 },
    /// The window is not one period per point: a missing, repeated or out-of-order price at this index.
    UnevenWindow { at: usize },
}

/// Where a price window stops being evenly spaced: `lag` counts points, so a
/// `lag`-step return only spans `lag` periods if every point is one period after
/// the last. `Err(i)` names the first point that breaks that (a gap, a repeat or
/// an out-of-order timestamp). Part of `check`, so it runs inside the zkVM guest.
pub fn evenly_spaced(points: &[Point]) -> Result<(), usize> {
    if points.len() < 2 {
        return Ok(());
    }
    let step = points[1].ts.checked_sub(points[0].ts).filter(|s| *s > 0).ok_or(1usize)?;
    for i in 2..points.len() {
        if points[i].ts.checked_sub(points[i - 1].ts) != Some(step) {
            return Err(i);
        }
    }
    Ok(())
}

/// Historical-simulation VaR: every `lag`-step return in the window is applied
/// to `amount`; the loss at the 5th-percentile worst return is the VaR.
/// Returns the VaR in token units (0 if even the bad tail is a gain).
pub fn value_at_risk(points: &[Point], amount: i128, lag: u32) -> Result<i128, RiskError> {
    let lag = lag as usize;
    if lag == 0 || points.len() < lag + 20 {
        return Err(RiskError::TooFewPoints);
    }
    if amount <= 0 {
        return Err(RiskError::BadAmount);
    }
    let mut pnl: Vec<i128> = Vec::with_capacity(points.len() - lag);
    for i in lag..points.len() {
        let (a, b) = (points[i - lag].price, points[i].price);
        if a <= 0 || b <= 0 {
            return Err(RiskError::BadPrice);
        }
        // Gain or loss on `amount` had it been held over this window; rounded towards a loss.
        pnl.push(((b - a) * amount).div_euclid(a));
    }
    pnl.sort_unstable();
    // Index of the 5th percentile, rounded towards the worse outcome.
    let idx = (pnl.len() * TAIL_PCT) / 100;
    Ok((-pnl[idx]).max(0))
}

/// The bytes the proof commits to, which the contract rebuilds from its own state.
pub fn journal(window: &[u8; 32], amount: i128, limit_bps: u32, lag: u32, var: i128) -> [u8; JOURNAL_LEN] {
    let mut j = [0u8; JOURNAL_LEN];
    j[..32].copy_from_slice(window);
    j[32..48].copy_from_slice(&amount.to_be_bytes());
    j[48..52].copy_from_slice(&limit_bps.to_be_bytes());
    j[52..56].copy_from_slice(&lag.to_be_bytes());
    j[56..72].copy_from_slice(&var.to_be_bytes());
    j
}

/// The whole check: fails unless the VaR is within the limit.
pub fn check(input: &Input) -> Result<([u8; JOURNAL_LEN], i128), RiskError> {
    // `lag` counts points as periods, so the proof only means what it says over an
    // evenly spaced window. This runs inside the zkVM: no proof exists for an uneven one.
    evenly_spaced(&input.points).map_err(|at| RiskError::UnevenWindow { at })?;
    let var = value_at_risk(&input.points, input.amount, input.lag)?;
    let limit = input.amount * input.limit_bps as i128 / 10_000;
    if var > limit {
        return Err(RiskError::OverLimit { var, limit });
    }
    let w = window_hash(&input.points);
    Ok((journal(&w, input.amount, input.limit_bps, input.lag, var), var))
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn series(f: impl Fn(u64) -> i128) -> Vec<Point> {
        (0..48).map(|i| Point { ts: 1_000 + i * 300, price: f(i) }).collect()
    }

    #[test]
    fn a_steady_price_has_no_risk() {
        let p = series(|_| 100_000_000_000_000);
        assert_eq!(value_at_risk(&p, 1_000_0000000, 12), Ok(0));
    }

    #[test]
    fn a_falling_price_shows_the_loss() {
        // Falls 1% every interval: over 12 intervals roughly 11.4%.
        let p = series(|i| (100_000_000_000_000f64 * 0.99f64.powi(i as i32)) as i128);
        let var = value_at_risk(&p, 1_000_0000000, 12).unwrap();
        assert!(var > 113_0000000 && var < 115_0000000, "{var}");
        let input = Input { points: p.clone(), amount: 1_000_0000000, limit_bps: 500, lag: 12 };
        assert!(matches!(check(&input), Err(RiskError::OverLimit { .. })));
        let input = Input { points: p, amount: 1_000_0000000, limit_bps: 1_200, lag: 12 };
        assert!(check(&input).is_ok());
    }

    #[test]
    fn too_short_a_history_is_refused() {
        let p = vec![Point { ts: 1, price: 1 }; 10];
        assert_eq!(value_at_risk(&p, 1, 12), Err(RiskError::TooFewPoints));
    }

    #[test]
    fn the_journal_binds_every_field() {
        let w = [7u8; 32];
        let a = journal(&w, 5, 100, 12, 1);
        assert_ne!(a, journal(&w, 6, 100, 12, 1));
        assert_ne!(a, journal(&w, 5, 101, 12, 1));
        assert_ne!(a, journal(&w, 5, 100, 12, 2));
        assert_ne!(a, journal(&[8u8; 32], 5, 100, 12, 1));
    }

    // Overflow boundaries. The arithmetic is plain i128 with overflow checks on
    // (the guest is built the same way), so an input that would overflow stops
    // the program: no proof exists for it, and nothing wraps around silently.

    #[test]
    fn realistic_extremes_do_not_overflow() {
        // A trillion USDC (7 decimals) at a price of 10^18, halving over the window.
        let p = series(|i| 1_000_000_000_000_000_000 - (i as i128) * 10_000_000_000_000_000);
        let var = value_at_risk(&p, 1_000_000_000_000_0000000, 12).unwrap();
        assert!(var > 0);
    }

    #[test]
    #[should_panic(expected = "overflow")]
    fn a_price_move_times_an_absurd_amount_fails_closed() {
        let p = series(|i| 1 + (i as i128) * 1_000_000_000_000_000_000);
        let _ = value_at_risk(&p, i128::MAX / 2, 12);
    }

    #[test]
    #[should_panic(expected = "overflow")]
    fn an_absurd_limit_product_fails_closed() {
        let p = series(|_| 100);
        let _ = check(&Input { points: p, amount: i128::MAX, limit_bps: 10_000, lag: 12 });
    }

    #[test]
    fn evenly_spaced_windows_only() {
        let at = |ts: &[u64]| ts.iter().map(|&t| Point { ts: t, price: 1 }).collect::<alloc::vec::Vec<_>>();
        assert_eq!(evenly_spaced(&at(&[0, 300, 600, 900])), Ok(()));
        assert_eq!(evenly_spaced(&at(&[0, 300, 900, 1200])), Err(2)); // a missing period
        assert_eq!(evenly_spaced(&at(&[0, 300, 300, 600])), Err(2)); // a repeated timestamp
        assert_eq!(evenly_spaced(&at(&[0, 300, 600, 450])), Err(3)); // out of order
        assert_eq!(evenly_spaced(&at(&[300, 0, 300])), Err(1)); // going backwards from the start
        assert_eq!(evenly_spaced(&at(&[5, 5])), Err(1));
        assert_eq!(evenly_spaced(&at(&[7])), Ok(()));
    }

    #[test]
    fn no_proof_over_an_uneven_window() {
        let base = series(|_| 100_000_000_000_000);
        let ok = Input { points: base.clone(), amount: 1_000_0000000, limit_bps: 500, lag: 12 };
        assert!(check(&ok).is_ok());
        let with = |p: Vec<Point>| check(&Input { points: p, amount: 1_000_0000000, limit_bps: 500, lag: 12 });
        // A missing period: 47 points, one 10-minute step.
        let mut missing = base.clone();
        missing.remove(20);
        assert_eq!(with(missing).unwrap_err(), RiskError::UnevenWindow { at: 20 });
        // A repeated timestamp.
        let mut repeated = base.clone();
        repeated[30].ts = repeated[29].ts;
        assert_eq!(with(repeated).unwrap_err(), RiskError::UnevenWindow { at: 30 });
        // Out of order.
        let mut swapped = base.clone();
        swapped.swap(10, 11);
        assert_eq!(with(swapped).unwrap_err(), RiskError::UnevenWindow { at: 10 });
        // Irregular but increasing.
        let mut irregular = base.clone();
        irregular[40].ts += 7;
        assert_eq!(with(irregular).unwrap_err(), RiskError::UnevenWindow { at: 40 });
        // Evenly spaced at another period is fine: the period is the price feed's.
        let hourly: Vec<Point> = base.iter().enumerate().map(|(i, p)| Point { ts: 1_000 + i as u64 * 3_600, price: p.price }).collect();
        assert!(with(hourly).is_ok());
    }
}
