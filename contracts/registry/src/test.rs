extern crate std;

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short,
    testutils::{Address as _, EnvTestConfig, Ledger as _},
    Address, Bytes, BytesN, Env, Symbol,
};
use std::{cell::Cell, vec::Vec as StdVec};

use crate::oracle::{Asset, PriceData};
use crate::{Criteria, Error, ExitReason, Phase, Registry, RegistryClient, Side, Status, Terms, ONE_R};

const STEP: u64 = 300;
const DAY: u64 = 86_400;
/// A tick boundary far from zero.
const T0: u64 = 1_800_000_000;
/// 100 dollars with the 14 decimals Reflector uses.
const P100: i128 = 100 * 100_000_000_000_000;

#[contract]
struct MockOracle;

#[contracttype]
enum MockKey {
    Last,
    Tick(u64),
}

#[contractimpl]
impl MockOracle {
    pub fn set(env: Env, at: u64, price: i128) {
        env.storage().persistent().set(&MockKey::Tick(at), &price);
        env.storage().instance().set(&MockKey::Last, &at);
    }
    /// The oracle publishes an update that has no value for our asset.
    pub fn skip(env: Env, at: u64) {
        env.storage().instance().set(&MockKey::Last, &at);
    }
    pub fn resolution(_env: Env) -> u32 {
        STEP as u32
    }
    pub fn history_retention_period(_env: Env) -> Option<u64> {
        Some(DAY)
    }
    pub fn last_timestamp(env: Env) -> u64 {
        env.storage().instance().get(&MockKey::Last).unwrap_or(0)
    }
    /// Like the real one: it promises a day, but forgets everything more than 255 ticks behind its newest tick.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let last = Self::last_timestamp(env.clone());
        if asset != Asset::Other(symbol_short!("BTC"))
            || timestamp + DAY < env.ledger().timestamp()
            || timestamp + 255 * STEP < last
        {
            return None;
        }
        let price = env.storage().persistent().get(&MockKey::Tick(timestamp))?;
        Some(PriceData { price, timestamp })
    }
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let last = Self::last_timestamp(env.clone());
        Self::price(env, asset, last)
    }
}

struct World {
    env: Env,
    registry: RegistryClient<'static>,
    oracle: MockOracleClient<'static>,
    owner: Address,
    operator: Address,
    now: u64,
    hashes: Cell<u8>,
}

impl World {
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().set_timestamp(T0);
        let oracle_id = env.register(MockOracle, ());
        let oracle = MockOracleClient::new(&env, &oracle_id);
        oracle.set(&T0, &P100);
        let registry_id = env.register(Registry, (oracle_id,));
        let registry = RegistryClient::new(&env, &registry_id);
        let owner = Address::generate(&env);
        let operator = Address::generate(&env);
        World { env, registry, oracle, owner, operator, now: T0, hashes: Cell::new(0) }
    }

    /// Fair terms with a new rules hash every time.
    fn terms(&self) -> Terms {
        self.hashes.set(self.hashes.get() + 1);
        Terms {
            rules_hash: BytesN::from_array(&self.env, &[self.hashes.get(); 32]),
            asset: symbol_short!("BTC"),
            cost_bps: 10,
            min_stop_bps: 50,
            max_stop_bps: 250,
            max_hold: 2 * DAY,
            ends_at: self.now + 30 * DAY,
        }
    }

    fn start(&self) -> u32 {
        self.registry.register(&self.owner, &self.operator, &self.terms())
    }

    /// Moves time to the next tick and publishes `percent` of the base price there.
    fn tick(&mut self, percent: f64) -> u64 {
        let at = self.now / STEP * STEP + STEP;
        self.oracle.set(&at, &((percent * 1e6) as i128 * P100 / 100_000_000));
        self.now = at;
        self.env.ledger().set_timestamp(at);
        at
    }

    fn wait(&mut self, seconds: u64) {
        self.now += seconds;
        self.env.ledger().set_timestamp(self.now);
    }

    /// Opens a trade shortly after a tick and fills it at 100.
    fn filled(&mut self, id: u32, side: Side, stop: u32, target: u32) -> u64 {
        self.wait(20);
        self.registry.open(&id, &side, &stop, &target);
        self.tick(100.0);
        let at = self.tick(100.0);
        self.registry.advance(&id, &10);
        assert_eq!(self.registry.position(&id).unwrap().entry_at, at);
        at
    }
}

#[test]
fn registers_the_terms_and_numbers_records() {
    let w = World::new();
    let terms = w.terms();
    let id = w.registry.register(&w.owner, &w.operator, &terms);
    assert_eq!(id, 1);
    let record = w.registry.record(&id);
    assert_eq!(record.terms, terms);
    assert_eq!(record.registered_at, T0);
    assert_eq!(record.status, Status::Running);
    assert_eq!(w.start(), 2);
    assert_eq!(w.registry.count(), 2);
    assert_eq!(w.registry.records_of(&w.owner).len(), 2);
    assert_eq!(w.registry.records(&2, &10).get(0).unwrap().id, 2);
    assert_eq!(w.registry.records(&3, &10).len(), 0);
}

#[test]
fn refuses_terms_that_cannot_give_a_fair_test() {
    let w = World::new();
    let t = w.terms();
    let try_with = |terms: Terms| w.registry.try_register(&w.owner, &w.operator, &terms).unwrap_err().unwrap();
    assert_eq!(try_with(Terms { cost_bps: 0, ..t.clone() }), Error::BadCost);
    assert_eq!(try_with(Terms { ends_at: T0 + 60, ..t.clone() }), Error::BadDuration);
    assert_eq!(try_with(Terms { ends_at: T0 + 800 * DAY, ..t.clone() }), Error::BadDuration);
    assert_eq!(try_with(Terms { max_hold: 0, ..t.clone() }), Error::BadHoldTime);
    assert_eq!(try_with(Terms { min_stop_bps: 5, max_stop_bps: 5, ..t.clone() }), Error::BadStop);
    assert_eq!(try_with(Terms { min_stop_bps: 200, max_stop_bps: 100, ..t.clone() }), Error::BadStop);
    assert_eq!(try_with(Terms { min_stop_bps: 100, max_stop_bps: 501, ..t.clone() }), Error::BadStop);
    assert_eq!(try_with(Terms { asset: Symbol::new(&w.env, "NOPE"), ..t }), Error::AssetNotQuoted);
}

#[test]
fn entry_uses_a_price_from_after_the_signal() {
    let mut w = World::new();
    let id = w.start();
    // The signal comes 20 seconds into a period. The next tick may already hold prices the trader saw.
    w.wait(20);
    w.registry.open(&id, &Side::Long, &200, &400);
    w.tick(105.0);
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.position(&id).unwrap().phase, Phase::Opening);
    let at = w.tick(110.0);
    w.registry.advance(&id, &10);
    let position = w.registry.position(&id).unwrap();
    assert_eq!(position.phase, Phase::Open);
    assert_eq!((position.entry, position.entry_at), (P100 * 110 / 100, at));
}

#[test]
fn signal_exactly_on_a_tick_waits_one_full_period() {
    let mut w = World::new();
    let id = w.start();
    w.registry.open(&id, &Side::Long, &200, &0);
    assert_eq!(w.registry.position(&id).unwrap().cursor, T0 + STEP);
    w.tick(101.0);
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.position(&id).unwrap().entry_at, T0 + STEP);
}

#[test]
fn target_pays_the_target_and_not_the_better_price() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    w.tick(109.0);
    w.registry.advance(&id, &10);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!(trade.reason, ExitReason::Target);
    assert_eq!(trade.exit, P100 * 104 / 100);
    // (400 - 10 cost) / 200 = 1.95R
    assert_eq!(trade.r, 19_500);
}

#[test]
fn stop_pays_the_real_price_when_the_market_gaps() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    w.tick(97.0);
    w.registry.advance(&id, &10);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!(trade.reason, ExitReason::Stop);
    // (-300 - 10) / 200 = -1.55R, worse than the planned -1R
    assert_eq!(trade.r, -15_500);
}

#[test]
fn short_trades_are_mirrored() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Short, 200, 400);
    w.tick(96.0);
    w.registry.advance(&id, &10);
    w.filled(id, Side::Short, 200, 400);
    w.tick(102.0);
    w.registry.advance(&id, &10);
    let trades = w.registry.trades(&id, &1, &10);
    assert_eq!(trades.get(0).unwrap().r, 19_500);
    assert_eq!(trades.get(1).unwrap().r, -10_500);
}

#[test]
fn a_silent_trader_cannot_hide_a_stop() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 0);
    w.tick(97.9);
    // The price recovers and only then does the trader ask to leave in profit.
    w.tick(103.0);
    w.registry.close(&id);
    w.tick(104.0);
    w.tick(105.0);
    // Anyone can run the check. No signature is needed.
    w.env.set_auths(&[]);
    w.registry.advance(&id, &50);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!(trade.reason, ExitReason::Stop);
    assert!(trade.r < -ONE_R);
}

#[test]
fn exit_signal_is_filled_at_a_later_price() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 0);
    w.tick(101.0);
    w.wait(20);
    w.registry.close(&id);
    assert_eq!(w.registry.try_close(&id).unwrap_err().unwrap(), Error::AlreadyClosing);
    w.tick(101.5);
    w.registry.advance(&id, &10);
    assert!(w.registry.position(&id).is_some());
    let at = w.tick(99.0);
    w.registry.advance(&id, &10);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!((trade.reason, trade.exit_at), (ExitReason::Signal, at));
    assert_eq!(trade.r, -5_500);
}

#[test]
fn exit_signal_before_the_fill_still_books_a_trade() {
    let mut w = World::new();
    let id = w.start();
    w.wait(20);
    w.registry.open(&id, &Side::Long, &200, &0);
    w.registry.close(&id);
    w.tick(100.0);
    w.tick(100.0);
    w.tick(100.0);
    w.registry.advance(&id, &10);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!(trade.reason, ExitReason::Signal);
    // Changing your mind costs the trading cost.
    assert_eq!(trade.r, -500);
}

#[test]
fn time_limit_closes_the_trade() {
    let mut w = World::new();
    let mut terms = w.terms();
    terms.max_hold = 2 * STEP;
    let id = w.registry.register(&w.owner, &w.operator, &terms);
    let entry_at = w.filled(id, Side::Long, 200, 0);
    w.tick(100.5);
    w.tick(101.0);
    w.registry.advance(&id, &10);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!((trade.reason, trade.exit_at), (ExitReason::Time, entry_at + 2 * STEP));
    assert_eq!(trade.r, 4_500);
}

#[test]
fn an_unchecked_trade_costs_two_stops() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    w.wait(DAY + 2 * STEP);
    w.tick(103.0);
    w.registry.advance(&id, &10);
    let trade = w.registry.trades(&id, &1, &10).get(0).unwrap();
    assert_eq!((trade.reason, trade.r), (ExitReason::Unverified, -20_500));
    assert_eq!(w.registry.record(&id).score.unverified, 1);
}

#[test]
fn a_tick_the_oracle_missed_is_skipped() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    w.wait(STEP);
    w.oracle.skip(&w.now);
    w.registry.advance(&id, &10);
    assert!(w.registry.position(&id).is_some());
    w.tick(104.5);
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.trades(&id, &1, &10).get(0).unwrap().reason, ExitReason::Target);
}

#[test]
fn checking_in_small_steps_gives_the_same_result() {
    let path = [100.2, 99.4, 98.6, 99.9, 101.7, 102.9, 104.2, 97.0];
    let run = |chunk: u32| {
        let mut w = World::new();
        let id = w.start();
        w.filled(id, Side::Long, 200, 400);
        for p in path {
            w.tick(p);
        }
        let mut waiting = path.len() as u32;
        while waiting > 0 {
            let left = w.registry.advance(&id, &chunk);
            assert!(left < waiting);
            waiting = left;
        }
        w.registry.trades(&id, &1, &1).get(0).unwrap()
    };
    let all = run(50);
    assert_eq!(all.reason, ExitReason::Target);
    assert_eq!(run(1), all);
    assert_eq!(run(3), all);
}

#[test]
fn one_trade_at_a_time_and_only_the_operator() {
    let mut w = World::new();
    let id = w.start();
    w.registry.open(&id, &Side::Long, &200, &400);
    assert_eq!(w.env.auths()[0].0, w.operator);
    assert_eq!(w.registry.try_open(&id, &Side::Short, &200, &400).unwrap_err().unwrap(), Error::PositionLive);
    w.tick(100.0);
    w.env.set_auths(&[]);
    assert!(w.registry.try_close(&id).is_err());
    assert!(w.registry.try_register(&w.owner, &w.operator, &w.terms()).is_err());
}

#[test]
fn refuses_stops_that_cannot_be_judged() {
    let w = World::new();
    let id = w.start();
    // The terms allow stops from 50 to 250.
    assert_eq!(w.registry.try_open(&id, &Side::Long, &49, &400).unwrap_err().unwrap(), Error::BadStop);
    assert_eq!(w.registry.try_open(&id, &Side::Long, &251, &400).unwrap_err().unwrap(), Error::BadStop);
    assert_eq!(w.registry.try_open(&id, &Side::Long, &200, &9_500).unwrap_err().unwrap(), Error::BadTarget);
    assert_eq!(w.registry.try_open(&9, &Side::Long, &200, &400).unwrap_err().unwrap(), Error::RecordNotFound);
}

#[test]
fn giving_up_early_stays_on_the_profile() {
    let mut w = World::new();
    let first = w.start();
    let second = w.start();
    assert_eq!(w.registry.finish(&first), Status::StoppedEarly);
    assert_eq!(w.registry.try_open(&first, &Side::Long, &200, &0).unwrap_err().unwrap(), Error::NotRunning);
    w.env.set_auths(&[]);
    assert!(w.registry.try_finish(&second).is_err());
    w.wait(31 * DAY);
    // After the end date anyone can close the book.
    assert_eq!(w.registry.finish(&second), Status::Completed);
    let profile = w.registry.profile(&w.owner);
    assert_eq!((profile.registered, profile.completed, profile.stopped_early), (2, 1, 1));
}

#[test]
fn a_record_cannot_end_over_a_live_trade() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    assert_eq!(w.registry.try_finish(&id).unwrap_err().unwrap(), Error::PositionLive);
    w.wait(31 * DAY);
    assert_eq!(w.registry.try_finish(&id).unwrap_err().unwrap(), Error::PositionLive);
}

#[test]
fn no_new_trade_after_the_end_date() {
    let mut w = World::new();
    let id = w.start();
    w.wait(30 * DAY);
    assert_eq!(w.registry.try_open(&id, &Side::Long, &200, &400).unwrap_err().unwrap(), Error::TestEnded);
}

#[test]
fn only_the_registered_rules_can_be_revealed() {
    let w = World::new();
    let rules = Bytes::from_slice(&w.env, b"BTC 1h, RSI(14) < 30, stop 2%, target 4%");
    let salt = BytesN::from_array(&w.env, &[9; 32]);
    let mut preimage = Bytes::from(salt.clone());
    preimage.append(&rules);
    let mut terms = w.terms();
    terms.rules_hash = w.env.crypto().sha256(&preimage).to_bytes();
    let id = w.registry.register(&w.owner, &w.operator, &terms);
    let edited = Bytes::from_slice(&w.env, b"BTC 1h, RSI(14) < 25, stop 2%, target 4%");
    assert!(!w.registry.check_rules(&id, &salt, &edited));
    assert_eq!(w.registry.try_reveal(&id, &salt, &edited).unwrap_err().unwrap(), Error::WrongRules);
    assert_eq!(w.registry.rules(&id), None);
    let long = Bytes::from_slice(&w.env, &[b'x'; 4_097]);
    assert_eq!(w.registry.try_reveal(&id, &salt, &long).unwrap_err().unwrap(), Error::RulesTooLong);
    let published = Criteria { min_trades: 0, revealed_only: true, ..EASY };
    assert!(!w.registry.meets(&id, &published));
    w.registry.reveal(&id, &salt, &rules);
    assert!(w.registry.record(&id).revealed);
    assert!(w.registry.meets(&id, &published));
    assert_eq!(w.registry.rules(&id).unwrap().text, rules);
    assert_eq!(w.registry.try_reveal(&id, &salt, &rules).unwrap_err().unwrap(), Error::AlreadyRevealed);
}

const EASY: Criteria = Criteria {
    min_trades: 1,
    min_days: 0,
    min_avg_r: i64::MIN / 1_000,
    max_drawdown_r: i64::MAX,
    max_unverified: 0,
    min_t_x100: 0,
    completed_only: false,
    revealed_only: false,
};

#[test]
fn a_stop_does_not_disappear_when_the_oracle_forgets_it() {
    // The oracle still promises this tick (it is less than a day old) but no longer answers for it.
    for ticks_later in [253, 254, 255, 256, 270, 284] {
        let mut w = World::new();
        let id = w.start();
        let entry_at = w.filled(id, Side::Long, 200, 0);
        w.tick(90.0);
        w.now = entry_at + STEP + ticks_later * STEP;
        w.env.ledger().set_timestamp(w.now);
        w.oracle.set(&w.now, &(P100 * 103 / 100));
        w.registry.close(&id);
        w.registry.advance(&id, &10);
        let trade = w.registry.trades(&id, &1, &1).get(0).unwrap();
        assert!(trade.r < -2 * ONE_R, "{ticks_later} ticks later: {:?} {}", trade.reason, trade.r);
        let want = if ticks_later < 255 { ExitReason::Stop } else { ExitReason::Unverified };
        assert_eq!(trade.reason, want, "{ticks_later} ticks later");
    }
}

#[test]
fn silence_does_not_pay_after_a_stop_was_reached() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 0);
    w.tick(97.5);
    w.registry.advance(&id, &10);
    w.filled(id, Side::Long, 200, 0);
    w.wait(DAY + 2 * STEP);
    w.tick(100.0);
    w.registry.advance(&id, &10);
    let trades = w.registry.trades(&id, &1, &10);
    assert_eq!(trades.get(1).unwrap().reason, ExitReason::Unverified);
    assert!(trades.get(1).unwrap().r < trades.get(0).unwrap().r);
}

#[test]
fn a_trade_ends_when_the_oracle_stops_quoting_the_asset() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 0);
    w.tick(98.5);
    // The oracle goes on for other assets, a keeper keeps checking.
    for _ in 0..23 {
        w.wait(3_600);
        w.oracle.skip(&w.now);
        w.registry.advance(&id, &50);
    }
    assert!(w.registry.position(&id).is_some());
    w.wait(3_600);
    w.oracle.skip(&w.now);
    w.registry.advance(&id, &50);
    assert_eq!(w.registry.trades(&id, &1, &1).get(0).unwrap().reason, ExitReason::Unverified);
    w.wait(31 * DAY);
    assert_eq!(w.registry.finish(&id), Status::Completed);
}

#[test]
fn a_trade_ends_when_the_whole_oracle_stops() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 0);
    w.wait(DAY - 1);
    w.registry.advance(&id, &50);
    assert!(w.registry.position(&id).is_some());
    w.wait(1);
    w.registry.advance(&id, &50);
    assert_eq!(w.registry.trades(&id, &1, &1).get(0).unwrap().reason, ExitReason::Unverified);
}

#[test]
fn no_entry_while_the_feed_is_catching_up() {
    let mut w = World::new();
    let id = w.start();
    w.tick(90.0);
    w.wait(20);
    w.registry.open(&id, &Side::Short, &200, &0);
    // The market is already at 60. The feed gets there in steps of 10%.
    for price in [81.0, 72.9, 65.6] {
        w.tick(price);
    }
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.position(&id).unwrap().phase, Phase::Opening);
    // A missed tick does not open the door either: there is nothing to compare the next price with.
    w.wait(STEP);
    w.oracle.skip(&w.now);
    w.tick(62.0);
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.position(&id).unwrap().phase, Phase::Opening);
    w.tick(61.0);
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.position(&id).unwrap().entry, P100 * 61 / 100);
}

#[test]
fn a_rules_hash_can_be_registered_once() {
    let w = World::new();
    let terms = w.terms();
    w.registry.register(&w.owner, &w.operator, &terms);
    let copycat = Address::generate(&w.env);
    assert_eq!(w.registry.try_register(&copycat, &copycat, &terms).unwrap_err().unwrap(), Error::HashTaken);
}

#[test]
fn other_contracts_can_ask_for_evidence() {
    let mut w = World::new();
    let id = w.start();
    let ask = Criteria { min_trades: 2, min_days: 3, min_avg_r: 1, max_drawdown_r: 2 * ONE_R, ..EASY };
    let win = |w: &mut World| {
        w.filled(id, Side::Long, 200, 400);
        w.tick(105.0);
        w.registry.advance(&id, &10);
    };
    win(&mut w);
    win(&mut w);
    // Waiting is not evidence. Only the time up to the last closed trade counts.
    w.wait(3 * DAY);
    assert!(!w.registry.meets(&id, &ask));
    win(&mut w);
    assert!(w.registry.meets(&id, &ask));
    assert!(!w.registry.meets(&id, &Criteria { min_trades: 4, ..ask.clone() }));
    assert!(!w.registry.meets(&id, &Criteria { completed_only: true, ..ask.clone() }));
    w.wait(31 * DAY);
    w.registry.finish(&id);
    assert!(w.registry.meets(&id, &Criteria { completed_only: true, ..ask }));
}

#[test]
fn evidence_does_not_pass_while_a_loss_may_be_waiting() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    w.tick(105.0);
    w.registry.advance(&id, &10);
    let ask = Criteria { max_drawdown_r: ONE_R, ..EASY };
    assert!(w.registry.meets(&id, &ask));
    w.filled(id, Side::Long, 200, 400);
    assert!(w.registry.meets(&id, &ask));
    w.tick(90.0);
    assert!(!w.registry.meets(&id, &ask));
    w.registry.advance(&id, &10);
    assert!(!w.registry.meets(&id, &ask));
}

#[test]
fn giving_up_while_ahead_does_not_pass() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 200, 400);
    w.tick(105.0);
    w.registry.advance(&id, &10);
    assert!(w.registry.meets(&id, &EASY));
    w.registry.finish(&id);
    assert!(!w.registry.meets(&id, &EASY));
}

#[test]
fn one_lucky_trade_and_many_flat_ones_are_not_evidence() {
    let mut w = World::new();
    let id = w.start();
    w.filled(id, Side::Long, 50, 200);
    w.tick(103.0);
    w.registry.advance(&id, &10);
    for _ in 0..9 {
        w.filled(id, Side::Long, 250, 0);
        w.wait(20);
        w.registry.close(&id);
        w.tick(100.0);
        w.tick(100.0);
        w.registry.advance(&id, &10);
    }
    let padded = Criteria { min_trades: 10, min_avg_r: ONE_R / 10, max_drawdown_r: ONE_R, ..EASY };
    assert!(w.registry.meets(&id, &padded));
    // With the imagined loss: average 0.222R, standard error 0.368R, so t is about 0.6.
    assert!(!w.registry.meets(&id, &Criteria { min_t_x100: 65, ..padded.clone() }));
    assert!(w.registry.meets(&id, &Criteria { min_t_x100: 55, ..padded }));
}

#[test]
fn equal_tiny_wins_are_not_evidence() {
    let mut w = World::new();
    let mut terms = w.terms();
    (terms.min_stop_bps, terms.max_stop_bps) = (5_000, 5_000);
    let id = w.registry.register(&w.owner, &w.operator, &terms);
    for _ in 0..12 {
        w.filled(id, Side::Long, 5_000, 100);
        w.tick(101.5);
        w.registry.advance(&id, &10);
    }
    assert_eq!(w.registry.record(&id).score.wins, 12);
    assert!(!w.registry.meets(&id, &Criteria { min_t_x100: 1, ..EASY }));
}

#[test]
fn the_result_does_not_depend_on_who_checks_first() {
    // The feed is silent for a bit more than a day and comes back at the target.
    let run = |somebody_checks_in_between: bool| {
        let mut w = World::new();
        let id = w.start();
        w.filled(id, Side::Long, 200, 400);
        for _ in 0..24 {
            w.wait(3_600);
            w.oracle.skip(&w.now);
            // A keeper keeps the trade from being forgotten, but stops just before the day is full.
            if w.now < T0 + DAY {
                w.registry.advance(&id, &50);
            }
        }
        if somebody_checks_in_between {
            w.registry.advance(&id, &50);
        }
        w.tick(105.0);
        if w.registry.position(&id).is_some() {
            w.registry.advance(&id, &50);
        }
        w.registry.trades(&id, &1, &1).get(0).unwrap()
    };
    assert_eq!(run(true), run(false));
    assert_eq!(run(true).reason, ExitReason::Unverified);
}

#[test]
fn an_unverified_trade_does_not_age_a_record() {
    let mut w = World::new();
    let id = w.start();
    let entry_at = w.filled(id, Side::Long, 200, 400);
    w.wait(300 * DAY);
    w.registry.advance(&id, &10);
    assert_eq!(w.registry.trades(&id, &1, &1).get(0).unwrap().exit_at, entry_at);
    assert!(!w.registry.meets(&id, &Criteria { min_days: 1, max_unverified: 1, ..EASY }));
}

/// Plays a random market and compares the contract with a second, separately written calculation.
fn compare_random_markets(seeds: core::ops::RangeInclusive<u64>) {
    for seed in seeds {
        let mut rng = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut next = move |n: u64| {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng % n
        };
        let mut w = World::new();
        let id = w.start();
        let mut percent = 100.0;
        let mut expected: StdVec<f64> = StdVec::new();
        for _ in 0..12 {
            let side = if next(2) == 0 { Side::Long } else { Side::Short };
            let stop = 50 + next(150) as u32;
            let target = if next(4) == 0 { 0 } else { stop + next(200) as u32 };
            w.wait(1 + next(280));
            w.registry.open(&id, &side, &stop, &target);
            let mut path = StdVec::new();
            for _ in 0..40 {
                percent *= 1.0 + (next(2001) as f64 - 1000.0) / 100_000.0;
                percent = (percent * 1e6_f64).trunc() / 1e6;
                w.tick(percent);
                path.push(percent);
            }
            w.registry.close(&id);
            for _ in 0..2 {
                w.tick(percent);
                path.push(percent);
            }
            while w.registry.position(&id).is_some() {
                w.registry.advance(&id, &(1 + next(9) as u32));
            }
            // Second calculation: floating point, whole path at once.
            let entry = path[1];
            let sign = if side == Side::Long { 1.0 } else { -1.0 };
            let moves: StdVec<f64> = path[2..].iter().map(|p| sign * (p - entry) / entry * 10_000.0).collect();
            let hit = moves.iter().find(|m| **m <= -(stop as f64) || (target > 0 && **m >= target as f64));
            let gross = match hit {
                Some(m) if *m > 0.0 => target as f64,
                Some(m) => *m,
                None => *moves.last().unwrap(),
            };
            expected.push((gross - 10.0) / stop as f64);
        }
        let trades = w.registry.trades(&id, &1, &50);
        let score = w.registry.record(&id).score;
        assert_eq!(trades.len() as usize, expected.len());
        let (mut net, mut peak, mut drawdown) = (0.0f64, 0.0f64, 0.0f64);
        for (trade, want) in trades.iter().zip(&expected) {
            assert!((trade.r as f64 / 1e4 - want).abs() < 2e-4, "seed {seed}: {} vs {want}", trade.r);
            net += want;
            peak = peak.max(net);
            drawdown = drawdown.max(peak - net);
        }
        assert!((score.net_r as f64 / 1e4 - net).abs() < 3e-3);
        assert!((score.max_drawdown_r as f64 / 1e4 - drawdown).abs() < 3e-3);
        assert_eq!(score.wins as usize, expected.iter().filter(|r| **r > 0.0).count());
        assert_eq!(score.net_r, score.won_r - score.lost_r);
    }
}

#[test]
fn random_markets_match_an_independent_calculation_a() {
    compare_random_markets(1..=4);
}

#[test]
fn random_markets_match_an_independent_calculation_b() {
    compare_random_markets(5..=8);
}

#[test]
fn random_markets_match_an_independent_calculation_c() {
    compare_random_markets(9..=12);
}
