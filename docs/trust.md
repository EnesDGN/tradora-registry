# What a record guarantees, and what it does not

## Guaranteed by the contract

- The rules hash, market, cost, longest holding time and end date cannot change after registration.
- Fills never use a price that existed when the signal arrived. The next oracle price can summarise minutes that have
  already passed, so it is skipped and the one after it is used.
- Every oracle price between entry and exit is checked in order. If a stop and an exit signal fall in the same stretch,
  the earlier one counts.
- A stop is filled at the oracle price that crossed it, which can be worse than the stop. A target is filled at the
  target, never better.
- Every trade pays the registered cost. Rounding always goes against the trader.
- A test that is stopped before its end date stays on the owner's profile as stopped early.
- There is no admin and no upgrade. Nobody, Tradora included, can edit or delete a record.

## Checkable by anyone, but not enforced

- **Did the signals follow the rules?** The contract cannot run arbitrary rules. Once the rules are published, the replay
  runs them again on public candles and lists entries and exits that were skipped or made up. Before that, a reader has
  to take the trader's word for it, and the app says so.
- **Is the arithmetic right?** `npm run audit` recalculates every result from the stored prices.

## Not solved

- **Many addresses.** A trader can register the same idea from ten addresses and show the best one. The profile covers
  one address only. A link between an address and a verified Tradora account is the planned answer.
- **Many records from one address.** They are all on the profile. A reader has to look at how many there are: the best of
  twenty tests is not evidence.
- **Five-minute prices.** A spike between two oracle prices is not seen. Tight stops look slightly better here than on an
  exchange, so stops under 0.2% are refused.
- **Prices for 24 hours.** The oracle keeps one day of prices. If nobody calls `advance` for that long, the trade is
  booked as a full loss and marked unverified. A long outage of the oracle or of the network would do the same to an
  honest trader.
- **The oracle.** The registry trusts Reflector's price. It is fixed when the contract is deployed.
- **Luck.** Under 30 trades the app says that the sample is too small. Above that it shows a range for the average result.
  Neither turns past results into a promise.
- **Test network.** Stellar resets the test network from time to time. Records on it do not last.
