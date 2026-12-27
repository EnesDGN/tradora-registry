use soroban_sdk::{contractevent, Address};

use crate::types::{Side, Status, Terms, Trade};

#[contractevent]
pub struct Registered {
    #[topic]
    pub owner: Address,
    #[topic]
    pub id: u32,
    pub operator: Address,
    pub terms: Terms,
}

#[contractevent]
pub struct Signal {
    #[topic]
    pub id: u32,
    pub no: u32,
    pub side: Side,
    pub stop_bps: u32,
    pub target_bps: u32,
    /// False for an entry signal, true for an exit signal.
    pub exit: bool,
}

#[contractevent]
pub struct Filled {
    #[topic]
    pub id: u32,
    pub no: u32,
    pub price: i128,
    pub at: u64,
}

#[contractevent]
pub struct Closed {
    #[topic]
    pub id: u32,
    pub trade: Trade,
    /// Total after this trade, in 1/10_000 R.
    pub net_r: i64,
}

#[contractevent]
pub struct Finished {
    #[topic]
    pub id: u32,
    pub status: Status,
}

#[contractevent]
pub struct Revealed {
    #[topic]
    pub id: u32,
}
