#![no_std]
//! Tradora Registry: pre-registration for trading strategies.
//!
//! A trader registers a hash of the rules, the cost and the end date before the first trade. From then on this
//! contract runs the paper trades itself: it takes every price from an on-chain oracle, checks stops and targets
//! tick by tick and keeps the score. There is no admin, no upgrade and no way to edit or delete a record.
//! No money moves: the contract never holds or transfers an asset.

mod events;
pub mod oracle;
mod score;
mod storage;
mod types;

#[cfg(test)]
mod test;

use events::{Closed, Filled, Finished, Registered, Revealed, Signal};
use oracle::{Asset, OracleClient};
use soroban_sdk::{contract, contractimpl, Address, Bytes, BytesN, Env, Vec};
pub use types::*;

const DAY: u64 = 86_400;
/// A test shorter than a day or longer than two years says little or never ends.
const MIN_DURATION: u64 = DAY;
const MAX_DURATION: u64 = 730 * DAY;
const MAX_HOLD: u64 = 90 * DAY;
/// Free trading does not exist, so a record cannot claim it.
const MIN_COST_BPS: u32 = 2;
const MAX_COST_BPS: u32 = 1_000;
/// Tighter stops cannot be judged fairly on five-minute prices.
const MIN_STOP_BPS: u32 = 20;
const MAX_STOP_BPS: u32 = 5_000;
/// The widest registered stop may be this many times the tightest one.
const MAX_STOP_RATIO: u32 = 5;
const MAX_TARGET_BPS: u32 = 9_000;
/// Reflector promises a day of history but answers `None` for anything more than 255 ticks behind its newest one.
/// Without this limit an old stop would look like a tick the oracle never published, and disappear.
const READABLE_TICKS: u64 = 255;
/// A trade whose asset has had no price for this long is closed as unverified.
const SILENT_FEED: u64 = DAY;
/// Reflector's nodes move a price by at most 10% per tick, so after a crash the feed trails the market and its next
/// ticks can be foreseen. No entry is filled on a tick that moved more than this, or that has
/// no tick right before it to compare with.
const MAX_ENTRY_STEP_BPS: i128 = 800;
/// Most trades or records returned by one call.
const PAGE: u32 = 50;
/// Longest rules text the registry keeps, in bytes.
const MAX_RULES: u32 = 4_096;

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// `oracle` is a SEP-40 price feed. It is fixed for the life of the contract.
    pub fn __constructor(env: Env, oracle: Address) {
        let client = OracleClient::new(&env, &oracle);
        storage::set_config(
            &env,
            &storage::Config {
                resolution: client.resolution() as u64,
                retention: client.history_retention_period().unwrap_or(DAY),
                oracle,
            },
        );
    }

    /// Pays the rent of the contract code for about 150 days. Anyone can call it. Without it the network archives the
    /// code, and the next user has to pay for bringing it back.
    pub fn renew(env: Env) {
        storage::renew_code(&env);
    }

    /// Starts a record. Returns its number.
    pub fn register(env: Env, owner: Address, operator: Address, terms: Terms) -> Result<u32, Error> {
        owner.require_auth();
        let now = env.ledger().timestamp();
        if !(MIN_COST_BPS..=MAX_COST_BPS).contains(&terms.cost_bps) {
            return Err(Error::BadCost);
        }
        if terms.ends_at < now + MIN_DURATION || terms.ends_at > now + MAX_DURATION {
            return Err(Error::BadDuration);
        }
        let Terms { min_stop_bps, max_stop_bps, .. } = terms;
        if min_stop_bps < MIN_STOP_BPS
            || max_stop_bps > MAX_STOP_BPS
            || !(min_stop_bps..=min_stop_bps.saturating_mul(MAX_STOP_RATIO)).contains(&max_stop_bps)
        {
            return Err(Error::BadStop);
        }
        // A copy of somebody else's hash, with their public signals repeated, would look like the same discovery.
        if storage::hash_taken(&env, &terms.rules_hash) {
            return Err(Error::HashTaken);
        }
        let config = storage::config(&env);
        if terms.max_hold < config.resolution || terms.max_hold > MAX_HOLD {
            return Err(Error::BadHoldTime);
        }
        let feed = OracleClient::new(&env, &config.oracle);
        if feed.lastprice(&Asset::Other(terms.asset.clone())).is_none() {
            return Err(Error::AssetNotQuoted);
        }

        let id = storage::next_id(&env);
        storage::add_to_owner(&env, &owner, id);
        storage::take_hash(&env, &terms.rules_hash, id);
        let record = Record {
            id,
            owner: owner.clone(),
            operator: operator.clone(),
            terms: terms.clone(),
            registered_at: now,
            status: Status::Running,
            finished_at: 0,
            revealed: false,
            started: 0,
            score: Score::default(),
        };
        storage::set_record(&env, &record);
        Registered { owner, id, operator, terms }.publish(&env);
        Ok(id)
    }

    /// Entry signal. The trade is filled at a later oracle price that nobody can know yet.
    /// Stop and target are distances from that price. `target_bps` 0 means no target.
    pub fn open(env: Env, id: u32, side: Side, stop_bps: u32, target_bps: u32) -> Result<u32, Error> {
        let mut record = storage::record(&env, id)?;
        record.operator.require_auth();
        let now = env.ledger().timestamp();
        if record.status != Status::Running {
            return Err(Error::NotRunning);
        }
        if now >= record.terms.ends_at {
            return Err(Error::TestEnded);
        }
        if storage::position(&env, id).is_some() {
            return Err(Error::PositionLive);
        }
        if !(record.terms.min_stop_bps..=record.terms.max_stop_bps).contains(&stop_bps) {
            return Err(Error::BadStop);
        }
        if target_bps > MAX_TARGET_BPS {
            return Err(Error::BadTarget);
        }

        record.started += 1;
        let no = record.started;
        storage::set_record(&env, &record);
        storage::set_position(
            &env,
            id,
            &Position {
                no,
                phase: Phase::Opening,
                side,
                stop_bps,
                target_bps,
                signal_at: now,
                exit_signal_at: 0,
                entry: 0,
                entry_at: 0,
                cursor: first_blind_tick(now, storage::config(&env).resolution),
                priced_at: now,
            },
        );
        Signal { id, no, side, stop_bps, target_bps, exit: false }.publish(&env);
        Ok(no)
    }

    /// Exit signal. Like the entry, it is filled at a price that does not exist yet.
    /// If the stop or the target is reached before that, the earlier event counts.
    pub fn close(env: Env, id: u32) -> Result<(), Error> {
        let record = storage::record(&env, id)?;
        record.operator.require_auth();
        let mut position = storage::position(&env, id).ok_or(Error::NoPosition)?;
        if position.exit_signal_at != 0 {
            return Err(Error::AlreadyClosing);
        }
        position.exit_signal_at = env.ledger().timestamp();
        if position.phase == Phase::Open {
            position.phase = Phase::Closing;
        }
        storage::set_position(&env, id, &position);
        Signal {
            id,
            no: position.no,
            side: position.side,
            stop_bps: position.stop_bps,
            target_bps: position.target_bps,
            exit: true,
        }
        .publish(&env);
        Ok(())
    }

    /// Checks up to `max_ticks` oracle prices for the live trade, oldest first. Anyone can call it, so a trader
    /// cannot hide a stop by staying silent. Returns the number of ticks still waiting to be checked.
    pub fn advance(env: Env, id: u32, max_ticks: u32) -> Result<u32, Error> {
        let mut record = storage::record(&env, id)?;
        let mut position = storage::position(&env, id).ok_or(Error::NoPosition)?;
        let config = storage::config(&env);
        let feed = OracleClient::new(&env, &config.oracle);
        let asset = Asset::Other(record.terms.asset.clone());
        let newest = feed.last_timestamp();
        let now = env.ledger().timestamp();

        for _ in 0..max_ticks {
            let tick = position.cursor;
            if tick > newest {
                break;
            }
            let forgotten = tick + READABLE_TICKS * config.resolution <= newest;
            // Judged by the tick and not by the clock, so the result does not depend on who calls, or when.
            let silent = tick >= position.priced_at + SILENT_FEED;
            if forgotten || silent || tick + config.retention <= now + config.resolution {
                return Ok(finish_unverified(&env, &mut record, &position));
            }
            let price_at = |tick: u64| feed.price(&asset, &tick).map(|p| p.price).filter(|p| *p > 0);
            position.cursor += config.resolution;
            // The oracle skipped this tick. It is still inside the history window, so nothing was lost.
            let Some(price) = price_at(tick) else {
                continue;
            };
            position.priced_at = tick;
            if position.phase == Phase::Opening {
                if price_at(tick - config.resolution).is_none_or(|before| jumped(before, price)) {
                    continue;
                }
                position.entry = price;
                position.entry_at = tick;
                position.phase = if position.exit_signal_at == 0 { Phase::Open } else { Phase::Closing };
                Filled { id, no: position.no, price, at: tick }.publish(&env);
                continue;
            }
            if let Some((exit, reason)) = exit_at(&position, &record.terms, tick, price, config.resolution) {
                let r = score::result_r(position.side, position.entry, exit, position.stop_bps, record.terms.cost_bps);
                finish_trade(&env, &mut record, &position, exit, tick, reason, r);
                return Ok(0);
            }
        }

        // The whole oracle is silent.
        if position.cursor > newest && now >= position.priced_at + SILENT_FEED {
            return Ok(finish_unverified(&env, &mut record, &position));
        }
        storage::set_position(&env, id, &position);
        storage::touch(&env, id);
        Ok(waiting(position.cursor, newest, config.resolution))
    }

    /// Ends a record without a live trade. Before the end date only the owner can do it, and the record is marked
    /// as stopped early. After the end date anyone can.
    pub fn finish(env: Env, id: u32) -> Result<Status, Error> {
        let mut record = storage::record(&env, id)?;
        if record.status != Status::Running {
            return Err(Error::NotRunning);
        }
        if storage::position(&env, id).is_some() {
            return Err(Error::PositionLive);
        }
        let now = env.ledger().timestamp();
        record.status = if now >= record.terms.ends_at {
            Status::Completed
        } else {
            record.owner.require_auth();
            Status::StoppedEarly
        };
        record.finished_at = now;
        storage::set_record(&env, &record);
        storage::count_finish(&env, &record.owner, record.status);
        Finished { id, status: record.status }.publish(&env);
        Ok(record.status)
    }

    /// Publishes the registered rules. Works only with the exact text and salt behind the hash.
    pub fn reveal(env: Env, id: u32, salt: BytesN<32>, rules: Bytes) -> Result<(), Error> {
        let mut record = storage::record(&env, id)?;
        record.owner.require_auth();
        if record.revealed {
            return Err(Error::AlreadyRevealed);
        }
        if rules.len() > MAX_RULES {
            return Err(Error::RulesTooLong);
        }
        if rules_hash(&env, &salt, &rules) != record.terms.rules_hash {
            return Err(Error::WrongRules);
        }
        record.revealed = true;
        storage::set_record(&env, &record);
        storage::set_rules(&env, id, &Rules { salt, text: rules });
        Revealed { id }.publish(&env);
        Ok(())
    }

    /// Tells whether a text and salt are the registered ones. Simulate this call to keep them private: a submitted
    /// transaction is public.
    pub fn check_rules(env: Env, id: u32, salt: BytesN<32>, rules: Bytes) -> Result<bool, Error> {
        Ok(rules_hash(&env, &salt, &rules) == storage::record(&env, id)?.terms.rules_hash)
    }

    pub fn record(env: Env, id: u32) -> Result<Record, Error> {
        storage::record(&env, id)
    }

    /// Records `from..from + limit`, at most 50 per call.
    pub fn records(env: Env, from: u32, limit: u32) -> Vec<Record> {
        let mut list = Vec::new(&env);
        let first = from.max(1);
        for id in first..first.saturating_add(limit.min(PAGE)) {
            match storage::record(&env, id) {
                Ok(record) => list.push_back(record),
                Err(_) => break,
            }
        }
        list
    }

    /// The published rules, or nothing while they are still private.
    pub fn rules(env: Env, id: u32) -> Option<Rules> {
        storage::rules(&env, id)
    }

    pub fn position(env: Env, id: u32) -> Option<Position> {
        storage::position(&env, id)
    }

    /// Closed trades `from..from + limit`, numbered from 1, at most 50 per call.
    pub fn trades(env: Env, id: u32, from: u32, limit: u32) -> Vec<Trade> {
        let mut list = Vec::new(&env);
        let first = from.max(1);
        for no in first..first.saturating_add(limit.min(PAGE)) {
            match storage::trade(&env, id, no) {
                Some(trade) => list.push_back(trade),
                None => break,
            }
        }
        list
    }

    /// Number of records so far. Records are numbered from 1.
    pub fn count(env: Env) -> u32 {
        storage::count(&env)
    }

    /// Every record of an owner, including the ones they gave up.
    pub fn records_of(env: Env, owner: Address) -> Vec<u32> {
        storage::owner_records(&env, &owner)
    }

    pub fn profile(env: Env, owner: Address) -> Profile {
        storage::profile(&env, &owner)
    }

    pub fn oracle(env: Env) -> Address {
        storage::config(&env).oracle
    }

    /// Lets another contract ask for a minimum of evidence before it relies on a strategy.
    /// Says something about the past only, never about future results.
    /// It does not check whether the signals followed the rules. No contract can do that for arbitrary rules: ask for
    /// `revealed_only` and replay them.
    /// A test that was given up never passes. A live trade with unchecked prices does not pass either, because a loss
    /// may be waiting in them: call `advance` first. The open result of a checked live trade is not counted.
    pub fn meets(env: Env, id: u32, criteria: Criteria) -> Result<bool, Error> {
        let record = storage::record(&env, id)?;
        let wanted = if criteria.completed_only { Status::Completed } else { record.status };
        if record.status == Status::StoppedEarly || record.status != wanted {
            return Ok(false);
        }
        if criteria.revealed_only && !record.revealed {
            return Ok(false);
        }
        if let Some(position) = storage::position(&env, id) {
            let config = storage::config(&env);
            let newest = OracleClient::new(&env, &config.oracle).last_timestamp();
            if position.cursor <= newest || position.cursor + 2 * config.resolution < env.ledger().timestamp() {
                return Ok(false);
            }
        }
        let score = &record.score;
        // Idle time after the last trade is not evidence.
        let until = storage::trade(&env, id, score.trades).map_or(record.registered_at, |last| last.exit_at);
        Ok(score.trades >= criteria.min_trades
            && until - record.registered_at >= criteria.min_days as u64 * DAY
            && score.net_r as i128 >= criteria.min_avg_r as i128 * score.trades as i128
            && score.max_drawdown_r <= criteria.max_drawdown_r
            && score.unverified <= criteria.max_unverified
            && score::t_at_least(score, criteria.min_t_x100))
    }
}

fn rules_hash(env: &Env, salt: &BytesN<32>, rules: &Bytes) -> BytesN<32> {
    let mut preimage = Bytes::from(salt.clone());
    preimage.append(rules);
    env.crypto().sha256(&preimage).to_bytes()
}

/// First tick whose whole price window starts after `signal_at`. A tick can summarise the period before it, so the
/// very next tick may already contain prices the trader saw. Skipping it removes that head start.
fn first_blind_tick(signal_at: u64, resolution: u64) -> u64 {
    (signal_at + resolution).div_ceil(resolution) * resolution
}

fn jumped(before: i128, price: i128) -> bool {
    (price - before).abs() * 10_000 > before * MAX_ENTRY_STEP_BPS
}

fn exit_at(position: &Position, terms: &Terms, tick: u64, price: i128, resolution: u64) -> Option<(i128, ExitReason)> {
    let Position { side, entry, stop_bps, target_bps, .. } = *position;
    if score::stop_hit(side, entry, price, stop_bps) {
        // Gaps count: the exit is the oracle price, not the stop level.
        return Some((price, ExitReason::Stop));
    }
    if score::target_hit(side, entry, price, target_bps) {
        return Some((score::target_price(side, entry, target_bps), ExitReason::Target));
    }
    if position.phase == Phase::Closing && tick >= first_blind_tick(position.exit_signal_at, resolution) {
        return Some((price, ExitReason::Signal));
    }
    if tick >= position.entry_at + terms.max_hold {
        return Some((price, ExitReason::Time));
    }
    None
}

/// Books a trade that can no longer be judged, dated at the last price that was seen. Returns the number of waiting
/// ticks, which is none.
fn finish_unverified(env: &Env, record: &mut Record, position: &Position) -> u32 {
    let r = score::unverified_r(position.stop_bps, record.terms.cost_bps);
    finish_trade(env, record, position, 0, position.priced_at, ExitReason::Unverified, r);
    0
}

fn finish_trade(
    env: &Env,
    record: &mut Record,
    position: &Position,
    exit: i128,
    exit_at: u64,
    reason: ExitReason,
    r: i64,
) {
    let trade = Trade {
        no: position.no,
        side: position.side,
        stop_bps: position.stop_bps,
        target_bps: position.target_bps,
        signal_at: position.signal_at,
        entry: position.entry,
        entry_at: position.entry_at,
        exit_signal_at: position.exit_signal_at,
        exit,
        exit_at,
        reason,
        r,
    };
    score::book(&mut record.score, r, reason == ExitReason::Unverified);
    storage::set_trade(env, record.id, &trade);
    storage::clear_position(env, record.id);
    storage::set_record(env, record);
    Closed { id: record.id, trade, net_r: record.score.net_r }.publish(env);
}

fn waiting(cursor: u64, newest: u64, resolution: u64) -> u32 {
    if cursor > newest {
        0
    } else {
        ((newest - cursor) / resolution + 1) as u32
    }
}
