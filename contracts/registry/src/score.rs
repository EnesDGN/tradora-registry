//! Result arithmetic. Integers only, always rounded against the trader.

use crate::types::{Score, Side, ONE_R};

/// Basis points kept with four extra digits.
const BPS_E4: i128 = 10_000 * 10_000;

/// Price move in favour of the trade, in 1/10_000 basis point, rounded down.
fn move_e4(side: Side, entry: i128, exit: i128) -> i128 {
    let gain = match side {
        Side::Long => exit - entry,
        Side::Short => entry - exit,
    };
    (gain * BPS_E4).div_euclid(entry)
}

/// Net result in 1/10_000 R: (move - cost) / stop distance.
pub fn result_r(side: Side, entry: i128, exit: i128, stop_bps: u32, cost_bps: u32) -> i64 {
    let net = move_e4(side, entry, exit) - cost_bps as i128 * ONE_R as i128;
    clamp(net.div_euclid(stop_bps as i128))
}

/// A trade nobody can check any more is booked as a full stop plus cost.
pub fn unverified_r(stop_bps: u32, cost_bps: u32) -> i64 {
    let net = -(stop_bps as i128 + cost_bps as i128) * ONE_R as i128;
    clamp(net.div_euclid(stop_bps as i128))
}

pub fn stop_hit(side: Side, entry: i128, price: i128, stop_bps: u32) -> bool {
    move_e4(side, entry, price) <= -(stop_bps as i128 * ONE_R as i128)
}

pub fn target_hit(side: Side, entry: i128, price: i128, target_bps: u32) -> bool {
    target_bps > 0 && move_e4(side, entry, price) >= target_bps as i128 * ONE_R as i128
}

/// Price of the target order. A better oracle price is not credited to the trader.
pub fn target_price(side: Side, entry: i128, target_bps: u32) -> i128 {
    let distance = entry * target_bps as i128 / 10_000;
    match side {
        Side::Long => entry + distance,
        Side::Short => entry - distance,
    }
}

pub fn book(score: &mut Score, r: i64, unverified: bool) {
    score.trades += 1;
    if r > 0 {
        score.wins += 1;
        score.won_r += r;
    } else {
        score.lost_r -= r;
    }
    if unverified {
        score.unverified += 1;
    }
    score.net_r += r;
    score.sum_sq_r += r as i128 * r as i128;
    score.peak_r = score.peak_r.max(score.net_r);
    score.max_drawdown_r = score.max_drawdown_r.max(score.peak_r - score.net_r);
}

fn clamp(value: i128) -> i64 {
    value.clamp(-1_000_000_000_000, 1_000_000_000_000) as i64
}
