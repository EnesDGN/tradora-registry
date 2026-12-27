//! The part of the SEP-40 price feed interface this contract reads.
//! Reflector's public ("Pulse") oracles implement it: <https://github.com/reflector-network/reflector-contract>

use soroban_sdk::{contractclient, contracttype, Address, Env, Symbol};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contractclient(name = "OracleClient")]
pub trait Oracle {
    /// Seconds between two price ticks.
    fn resolution(env: Env) -> u32;
    /// How long old ticks stay readable, in seconds.
    fn history_retention_period(env: Env) -> Option<u64>;
    /// Timestamp of the newest tick.
    fn last_timestamp(env: Env) -> u64;
    /// Price at one tick, `None` when the oracle has no value for it.
    fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
    /// Newest price of an asset, `None` when it is not quoted.
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}
