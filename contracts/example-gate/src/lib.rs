#![no_std]
//! Example consumer of the Tradora Registry.
//!
//! A vault, a competition or a directory often has to decide which strategies it lets in. This contract lists a
//! strategy only when the registry says that its forward test has enough trades, enough days and a bounded loss.
//! It is a pattern to copy, not a product: past results say nothing certain about the future.

use soroban_sdk::{contract, contractclient, contracterror, contractimpl, contracttype, Address, Env};

/// Same fields as `Criteria` in the registry.
#[contracttype]
#[derive(Clone)]
pub struct Criteria {
    pub min_trades: u32,
    pub min_days: u32,
    pub min_avg_r: i64,
    pub max_drawdown_r: i64,
    pub max_unverified: u32,
    pub min_t_x100: u32,
    pub completed_only: bool,
    pub revealed_only: bool,
}

/// The one registry function this contract needs.
#[contractclient(name = "RegistryClient")]
pub trait Registry {
    fn meets(env: Env, id: u32, criteria: Criteria) -> bool;
}

#[contracttype]
enum Key {
    Registry,
    Criteria,
    Listed(u32),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotEnoughEvidence = 1,
}

#[contract]
pub struct Gate;

#[contractimpl]
impl Gate {
    pub fn __constructor(env: Env, registry: Address, criteria: Criteria) {
        env.storage().instance().set(&Key::Registry, &registry);
        env.storage().instance().set(&Key::Criteria, &criteria);
    }

    /// Lists a strategy. Anyone can ask, the registry decides. The answer is a snapshot: a real product would ask
    /// again before it relies on the listing.
    pub fn list(env: Env, record_id: u32) -> Result<(), Error> {
        let registry: Address = env.storage().instance().get(&Key::Registry).unwrap();
        let criteria: Criteria = env.storage().instance().get(&Key::Criteria).unwrap();
        if !RegistryClient::new(&env, &registry).meets(&record_id, &criteria) {
            return Err(Error::NotEnoughEvidence);
        }
        env.storage().persistent().set(&Key::Listed(record_id), &true);
        Ok(())
    }

    pub fn is_listed(env: Env, record_id: u32) -> bool {
        env.storage().persistent().has(&Key::Listed(record_id))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::EnvTestConfig;

    /// Stands in for the registry: record 1 has the evidence, record 2 does not.
    #[contract]
    struct FakeRegistry;

    #[contractimpl]
    impl FakeRegistry {
        pub fn meets(_env: Env, id: u32, criteria: Criteria) -> bool {
            id == 1 && criteria.min_trades == 30
        }
    }

    #[test]
    fn lists_only_with_enough_evidence() {
        let env = Env::new_with_config(EnvTestConfig { capture_snapshot_at_drop: false });
        let registry = env.register(FakeRegistry, ());
        let criteria = Criteria {
            min_trades: 30,
            min_days: 60,
            min_avg_r: 500,
            max_drawdown_r: 100_000,
            max_unverified: 0,
            min_t_x100: 200,
            completed_only: false,
            revealed_only: true,
        };
        let gate = GateClient::new(&env, &env.register(Gate, (registry, criteria)));
        gate.list(&1);
        assert!(gate.is_listed(&1));
        assert_eq!(gate.try_list(&2), Err(Ok(Error::NotEnoughEvidence)));
        assert!(!gate.is_listed(&2));
    }
}
