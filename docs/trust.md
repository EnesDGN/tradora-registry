# What the contract enforces, and what it does not

## Enforced by the contract

- The rules hash, market, cost, stop range, longest holding time and end date cannot change after registration.
- A rules hash can be registered once, so nobody can copy a hash and claim the same discovery.
- Fills never use a price that existed when the signal arrived. The next oracle price can summarise minutes that have
  already passed, so it is skipped and the one after it is used.
- No entry is filled on a price that moved more than 8% in one step. Reflector's nodes limit how fast a price can move, so
  after a crash the next prices can be foreseen.
- Every oracle price between entry and exit is checked in order. If a stop and an exit signal fall in the same stretch,
  the earlier one counts.
- A stop is filled at the oracle price that crossed it, which can be worse than the stop. A target is filled at the
  target, never better.
- Every trade pays the registered cost. Rounding always goes against the trader.
- A trade that nobody checked in time costs twice the planned loss and is counted as unverified. As long as prices are
  checked within about 21 hours, the result does not depend on who calls `advance`, or when.
- A test that is stopped before its end date stays on the owner's profile as stopped early.
- The registry has no admin and no upgrade. Nobody, Tradora included, can edit or delete a record.

## Checkable by anyone, but not enforced

- **Did the signals follow the rules?** The contract cannot run arbitrary rules. Once the rules are published, the replay
  runs them again on public candles and lists entries and exits that were skipped or made up. Before that, a reader has
  to take the trader's word for it, and the app says so. A contract that uses `meets` can set `revealed_only` to turn
  such records away.
- **Is the arithmetic right?** `npm run audit` recalculates every result from the stored prices.

- **Was the backtest real?** The summary sealed next to the rules is the trader's own statement. The contract never sees
  it as a number. What sealing gives is the date: the statement was made before the live results and cannot be adjusted to
  them. Whoever has the rules can run the backtest again.

## Not solved

- **Old candles.** The replay needs public candles, and the source keeps the newest 5000 of each timeframe: about 17 days
  of 5-minute candles, 52 days of 15-minute ones, 208 days of 1-hour ones. Older signals are shown as unchecked, which also
  protects a trader who waits long enough before publishing the rules. There is no answer to this yet.
- **Signals by hand.** A signal has to leave within ten minutes of the close of its candle. That is hard to do by hand for
  weeks, so a record made by hand will often show gaps. The runner exists for that.
- **Many addresses.** A trader can register the same idea from ten addresses and show the best one. The profile covers
  one address only. A link between an address and a verified Tradora account is the planned answer.
- **Records a product makes for its users.** `tools/service.ts` holds the keys of the members. Whoever runs it can register,
  publish and give up tests in their name, but cannot change a result, a rule or a date any more than a trader can.
- **Many records from one address.** They are all on the profile. A reader has to look at how many there are: the best of
  twenty tests is not evidence.
- **Five-minute prices.** A spike between two oracle prices is not seen. Tight stops look slightly better here than on an
  exchange, so stops under 0.2% are refused.
- **About 21 hours to check a price.** Reflector answers for its newest 255 five-minute prices. If nobody calls `advance`
  for that long, the trade is booked as unverified. A long outage of the oracle or of the network would do the same to an
  honest trader, even to a trade that was never filled.
- **Gaps.** If the price jumps over a stop by more than one extra stop distance, an unverified trade costs less than the
  real loss. Anyone can prevent it by calling `advance`, and `meets` can ask for zero unverified trades.
- **The open trade.** `meets` refuses while prices are waiting to be checked, but it does not count the open result of a
  live trade.
- **The cost.** The trader picks it, from 0.02% up. It is part of the public terms: a low cost on a thin market is a reason
  to doubt a record.
- **The oracle.** The registry trusts Reflector's price. Reflector has its own operators and can be upgraded by them. The
  address of the oracle is fixed when the registry is deployed.
- **Closed markets.** An asset without a price for a day closes its trades as unverified. The crypto feed never closes. A
  registry on a feed that rests at weekends would need another limit.
- **Luck.** Under 30 trades the app says that the sample is too small. Above that it shows a range for the average result.
  Neither turns past results into a promise.
- **Gaps in the oracle.** A trade is filled only when the price before it exists too. An asset that is quoted on every
  other tick would never be filled.
- **Old records.** Ledger storage is rented. A record that nobody touches for about 150 days is archived and has to be
  restored before it can be read. This has not been tried yet.
- **Test network.** Stellar resets the test network from time to time. Records on it do not last.
