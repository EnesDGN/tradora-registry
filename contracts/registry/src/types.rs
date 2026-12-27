use soroban_sdk::{contracterror, contracttype, Address, Bytes, BytesN, Symbol};

/// One R (the amount risked on a trade) in fixed point. `15_000` means +1.5R.
pub const ONE_R: i64 = 10_000;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Side {
    Long = 0,
    Short = 1,
}

/// Where the live position of a record stands.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Phase {
    /// Signal received, waiting for a price that did not exist at signal time.
    Opening = 0,
    Open = 1,
    /// Exit signal received, waiting for a price that did not exist at signal time.
    Closing = 2,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ExitReason {
    Target = 0,
    Stop = 1,
    /// The strategy asked to leave.
    Signal = 2,
    /// The registered maximum holding time ran out.
    Time = 3,
    /// The prices needed to judge the trade are gone: nobody checked it in time, or the oracle stopped quoting the
    /// asset. Booked as twice the planned loss, so that silence rarely pays. It still can after a
    /// very large gap: ask for `max_unverified: 0`.
    Unverified = 4,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Running = 0,
    /// Ran until the end date fixed at registration.
    Completed = 1,
    /// The owner gave up before the end date. Stays visible.
    StoppedEarly = 2,
}

/// Everything the owner commits to before the first trade. Nothing here can change later.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// `sha256(salt || rules)`. The rules stay private until the owner reveals them.
    pub rules_hash: BytesN<32>,
    /// Oracle ticker, for example `BTC`.
    pub asset: Symbol,
    /// Round-trip trading cost charged to every trade, in basis points.
    pub cost_bps: u32,
    /// Tightest and widest stop a trade may use, in basis points. Results are measured in stops, so a trader who
    /// could choose any stop for any trade could also choose how much each trade counts.
    pub min_stop_bps: u32,
    pub max_stop_bps: u32,
    /// Longest time a trade may stay open, in seconds.
    pub max_hold: u64,
    /// End of the test. No entry signal is accepted from this moment on.
    pub ends_at: u64,
}

/// Running result, updated by the contract each time a trade closes. All `*_r` values are in 1/10_000 R.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Score {
    pub trades: u32,
    pub wins: u32,
    pub unverified: u32,
    pub net_r: i64,
    pub won_r: i64,
    pub lost_r: i64,
    pub peak_r: i64,
    pub max_drawdown_r: i64,
    /// Sum of squared results, so a reader can work out the spread without loading every trade.
    pub sum_sq_r: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Record {
    pub id: u32,
    pub owner: Address,
    /// Address allowed to send signals, for example an automated strategy engine.
    pub operator: Address,
    pub terms: Terms,
    pub registered_at: u64,
    pub status: Status,
    /// Zero while the record is running.
    pub finished_at: u64,
    pub revealed: bool,
    /// Trades started so far, the live one included.
    pub started: u32,
    pub score: Score,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub no: u32,
    pub phase: Phase,
    pub side: Side,
    pub stop_bps: u32,
    /// Zero when the trade has no target.
    pub target_bps: u32,
    pub signal_at: u64,
    pub exit_signal_at: u64,
    pub entry: i128,
    pub entry_at: u64,
    /// Next oracle tick to check.
    pub cursor: u64,
    /// Last tick with a price, or the signal time before there was one.
    pub priced_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trade {
    pub no: u32,
    pub side: Side,
    pub stop_bps: u32,
    pub target_bps: u32,
    pub signal_at: u64,
    pub entry: i128,
    pub entry_at: u64,
    /// Zero when the strategy never asked to leave.
    pub exit_signal_at: u64,
    pub exit: i128,
    pub exit_at: u64,
    pub reason: ExitReason,
    /// Net result in 1/10_000 R, cost included.
    pub r: i64,
}

/// The registered rules after the owner published them.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rules {
    pub salt: BytesN<32>,
    pub text: Bytes,
}

/// How many tests an owner started, and how many of them were given up.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Profile {
    pub registered: u32,
    pub completed: u32,
    pub stopped_early: u32,
}

/// Minimum evidence another contract can ask for, see `meets`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Criteria {
    pub min_trades: u32,
    /// Days between the registration and the last closed trade.
    pub min_days: u32,
    /// Lowest acceptable average result per trade, in 1/10_000 R.
    pub min_avg_r: i64,
    /// Highest acceptable drawdown, in 1/10_000 R.
    pub max_drawdown_r: i64,
    pub max_unverified: u32,
    /// Lowest acceptable t-statistic of the results, times 100: the average result divided by its own uncertainty.
    /// One lucky trade among many flat ones scores below 1, however good the average looks. One extra loss of 1R is
    /// counted in, because a strategy that has not lost yet has not shown what its losses look like.
    pub min_t_x100: u32,
    /// Only accept tests that ran until their registered end date.
    pub completed_only: bool,
    /// Only accept tests whose rules are published, so that anyone can compare the signals with them.
    pub revealed_only: bool,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    RecordNotFound = 1,
    AssetNotQuoted = 2,
    BadCost = 3,
    BadDuration = 4,
    BadHoldTime = 5,
    BadStop = 6,
    BadTarget = 7,
    NotRunning = 8,
    TestEnded = 9,
    PositionLive = 10,
    NoPosition = 11,
    AlreadyClosing = 12,
    WrongRules = 13,
    AlreadyRevealed = 14,
    RulesTooLong = 15,
    HashTaken = 16,
}
