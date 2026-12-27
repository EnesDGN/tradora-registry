use soroban_sdk::{contracttype, Address, BytesN, Env, IntoVal, Val, Vec};

use crate::types::{Error, Position, Profile, Record, Rules, Status, Trade};

/// Renew an entry when less than this many ledgers are left (about 30 days at 5 seconds).
const RENEW_BELOW: u32 = 518_400;
/// Keep it for about 150 days. Older entries are archived by the network and can be restored, never lost.
const KEEP_FOR: u32 = 2_592_000;

#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub oracle: Address,
    pub resolution: u64,
    pub retention: u64,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Count,
    Record(u32),
    Position(u32),
    Trade(u32, u32),
    Rules(u32),
    Owner(Address),
    Profile(Address),
    /// Record that holds a rules hash.
    Hash(BytesN<32>),
}

fn put<V: IntoVal<Env, Val>>(env: &Env, key: &Key, value: &V) {
    env.storage().persistent().set(key, value);
    renew(env, key);
}

fn renew(env: &Env, key: &Key) {
    let keep = KEEP_FOR.min(env.storage().max_ttl());
    env.storage().persistent().extend_ttl(key, RENEW_BELOW.min(keep), keep);
}

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&Key::Config, config);
}

pub fn config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

pub fn count(env: &Env) -> u32 {
    env.storage().instance().get(&Key::Count).unwrap_or(0)
}

pub fn next_id(env: &Env) -> u32 {
    let id = count(env) + 1;
    env.storage().instance().set(&Key::Count, &id);
    id
}

pub fn record(env: &Env, id: u32) -> Result<Record, Error> {
    env.storage().persistent().get(&Key::Record(id)).ok_or(Error::RecordNotFound)
}

pub fn set_record(env: &Env, record: &Record) {
    put(env, &Key::Record(record.id), record);
    // Only the small instance entry. Renewing the code costs far more, and would hit whoever happens to come by.
    let keep = KEEP_FOR.min(env.storage().max_ttl());
    let registry = env.current_contract_address();
    env.deployer().extend_ttl_for_contract_instance(registry, RENEW_BELOW.min(keep), keep);
}

/// Keeps the contract code itself readable.
pub fn renew_code(env: &Env) {
    let keep = KEEP_FOR.min(env.storage().max_ttl());
    env.deployer().extend_ttl(env.current_contract_address(), RENEW_BELOW.min(keep), keep);
}

/// Keeps a record alive while its trade is being checked.
pub fn touch(env: &Env, id: u32) {
    renew(env, &Key::Record(id));
}

pub fn position(env: &Env, id: u32) -> Option<Position> {
    env.storage().persistent().get(&Key::Position(id))
}

pub fn set_position(env: &Env, id: u32, position: &Position) {
    put(env, &Key::Position(id), position);
}

pub fn clear_position(env: &Env, id: u32) {
    env.storage().persistent().remove(&Key::Position(id));
}

pub fn trade(env: &Env, id: u32, no: u32) -> Option<Trade> {
    env.storage().persistent().get(&Key::Trade(id, no))
}

pub fn set_trade(env: &Env, id: u32, trade: &Trade) {
    put(env, &Key::Trade(id, trade.no), trade);
}

pub fn rules(env: &Env, id: u32) -> Option<Rules> {
    env.storage().persistent().get(&Key::Rules(id))
}

pub fn set_rules(env: &Env, id: u32, rules: &Rules) {
    put(env, &Key::Rules(id), rules);
}

pub fn hash_taken(env: &Env, hash: &BytesN<32>) -> bool {
    env.storage().persistent().has(&Key::Hash(hash.clone()))
}

pub fn take_hash(env: &Env, hash: &BytesN<32>, id: u32) {
    put(env, &Key::Hash(hash.clone()), &id);
}

pub fn owner_records(env: &Env, owner: &Address) -> Vec<u32> {
    env.storage().persistent().get(&Key::Owner(owner.clone())).unwrap_or_else(|| Vec::new(env))
}

pub fn profile(env: &Env, owner: &Address) -> Profile {
    env.storage().persistent().get(&Key::Profile(owner.clone())).unwrap_or_default()
}

pub fn add_to_owner(env: &Env, owner: &Address, id: u32) {
    let mut ids = owner_records(env, owner);
    ids.push_back(id);
    put(env, &Key::Owner(owner.clone()), &ids);
    let mut profile = profile(env, owner);
    profile.registered += 1;
    put(env, &Key::Profile(owner.clone()), &profile);
}

pub fn count_finish(env: &Env, owner: &Address, status: Status) {
    let mut profile = profile(env, owner);
    match status {
        Status::Completed => profile.completed += 1,
        Status::StoppedEarly => profile.stopped_early += 1,
        Status::Running => {}
    }
    put(env, &Key::Profile(owner.clone()), &profile);
}
