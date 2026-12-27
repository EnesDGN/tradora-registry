# Tradora Registry

A public register for trading strategies on Stellar. The rules are sealed **before** the first trade, and a Soroban
contract keeps the score.

Anyone can show a good backtest or a good month. The bad months, the edited rules and the abandoned accounts stay out of
sight. Medicine answered the same problem with trial registries: you say what you will test before you know the result,
and the entry stays even when the result is bad. This project does that for trading strategies.

- **Try it:** [enesdgn.github.io/tradora-registry](https://enesdgn.github.io/tradora-registry/), no wallet needed.
- **Status:** working on the Stellar **test network**. Not on mainnet, not audited.
- **Contract:** [`CCO3Z6XU…OREL4WZ3CH`](https://stellar.expert/explorer/testnet/contract/CCO3Z6XUB2GM7G2TDRJ5ZZWDRSQJZL4YPSLMRAQ7N2J6LYOREL4WZ3CH)
- **No money:** every trade is a paper trade. The contract holds no funds, has no admin and cannot be upgraded.
- **Not advice:** a record shows what a set of rules did in one stretch of time, nothing about the future.

## How a record works

1. **Register.** The trader seals `sha256(salt ‖ rules)`, the market, the trading cost, the range of allowed stops, the
   longest holding time and the end date. None of them can change later.
2. **Signal.** The strategy engine calls `open` or `close`. It gives a direction, a stop distance and a target distance.
   It cannot give a price.
3. **Fill.** The contract fills the trade at the first [Reflector](https://reflector.network) price whose whole
   five-minute period starts after the signal. That price does not exist yet when the signal is sent, and a price that
   jumped more than 8% in one step is never used for an entry.
4. **Advance.** `advance` walks through every oracle price since the entry, oldest first, and applies stop, target, exit
   signal and time limit. Anyone may call it, so a trader cannot hide a loss by staying silent.
5. **Reveal.** When the owner publishes the rules, the contract accepts only the exact text behind the hash. From then
   on anyone can replay the rules on public candles and see which signals were skipped or made up. Public candles do not
   last: about 17 days back for 5-minute candles, 208 days for 1-hour ones. Older signals are shown as unchecked.

The sealed rules may carry a summary of the backtest that led to them. Whoever reads the record then sees two columns: what
the trader said the rules had done before, and what they have done since. The first column is only a claim, but it cannot
be improved once the live results come in.

Results are kept in **R**: the profit or loss divided by the amount risked on the trade. Costs are always included and
every rounding goes against the trader.

## Why it needs a contract

A timestamped hash proves that a text existed. It does not prove what happened next. Here the contract itself does the
part people cheat with: it picks the fill price, finds the stop, charges the cost, books an unchecked trade as twice the
planned loss and keeps abandoned tests on the profile. Other contracts can build on the result:

```rust
// contracts/example-gate: list a strategy only with enough evidence behind it
if !RegistryClient::new(&env, &registry).meets(&record_id, &criteria) {
    return Err(Error::NotEnoughEvidence);
}
```

`criteria` holds the minimum number of trades and days, the minimum average R, the largest drawdown, the number of
unverified trades that is still acceptable and a minimum t-statistic, which filters out records that owe everything to
one lucky trade. A test that was given up never passes, and neither does a record with prices still waiting to be checked:
call `advance` first.

`meets` cannot tell whether the signals followed the rules, because no contract can run arbitrary rules. Set
`revealed_only`, as the example gate does, to accept only records whose rules are public, and replay them with
`npm run audit`.

## Try it

You need Node 22.18 or newer from nodejs.org. Some Linux packages of Node leave out TypeScript support.

```bash
npm install
npm run dev      # the web app; it makes a free testnet wallet in your browser
npm run audit    # recalculates every result of every record from the ledger, without a key
npm test         # rule evaluator, replay and arithmetic
```

The contract tests need Rust with the `wasm32v1-none` target:

```bash
cargo test
```

They compare the contract with a second, separately written calculation on random markets, and play through the ways to
cheat we know of: hiding a stop, staying silent, padding a record with flat trades, quitting while ahead, copying a hash.

## Run your own

| Tool | What it does | Key |
|---|---|---|
| `node tools/register.ts strategies/btc-1h-rsi-dip.json rules` | Registers a strategy and keeps its rules file | `OWNER_SECRET` |
| `node tools/runner.ts rules --watch` | Runs the rules on every new candle and sends the signals. Takes more than one folder | `OPERATOR_SECRET` |
| `node tools/keeper.ts --watch` | Checks waiting prices for every running record, whoever owns it | `KEEPER_SECRET` |
| `node tools/audit.ts [record]` | Checks the ledger from the outside | none |
| `node tools/service.ts rules` | Lets a product register and follow records for users who have no wallet, see below | `OWNER_SEED` |
| `node tools/renew.ts` | Pays the storage rent of the contract code, needed every few months | `KEEPER_SECRET` |

To automate a record made in the web app, rename its rules file to `<record number>.json`, put it in the rules folder and
give the runner the secret from the downloaded wallet file.

### For a product with its own users

`tools/service.ts` is a small HTTP service for the machine a product runs on. The product decides which user may do what;
the service holds the keys, pays the fees and talks to Stellar. Every member gets an address of their own, worked out from
`OWNER_SEED` and the member's identifier, so their abandoned tests stay next to the others. Nothing on the ledger leads
from the address back to the person.

| Request | |
|---|---|
| `GET /members/{id}/records` | All records of a member, with the sealed backtest and the live result |
| `POST /members/{id}/records` | Seals a strategy: `{strategy, days, maxHold, costBps, publish, ref}` |
| `GET /members/{id}/records/{n}` | One record with its open trade and its closed ones |
| `POST /members/{id}/records/{n}/publish` | Publishes the rules, for good |
| `POST /members/{id}/records/{n}/stop` | Gives the test up. It stays public as stopped early |
| `DELETE /members/{id}` | Deletes the rules files kept here. The ledger keeps its records |

It needs `SERVICE_TOKEN`, `OWNER_SEED` and `OPERATOR_ADDRESS`, listens on `127.0.0.1` only and works on the test network
only, because it takes its fees from the test network's faucet. Whoever holds the seed can act for every member.

Keys are read from the environment, are for the test network and are never printed. The key that signs signals can be
different from the key that owns the record, so the owner key never has to sit on a server.

Measured on the test network on 28 December 2026: registering a strategy costs about 0.22 XLM, a signal about 0.09 XLM and
checking 80 prices about 0.003 XLM. Most of it is storage rent for 150 days.

## Layout

```
contracts/registry       the registry
contracts/example-gate   a small contract that relies on it
lib                      TypeScript client, rule evaluator, replay and checks
tools                    register, service, runner, keeper, audit, renew
app                      the web app (English and Turkish)
strategies               example strategies
docs/trust.md            what the contract enforces, and what it does not
```

The rule format is the one [Tradora](https://www.tradora.app) uses for its backtests. This repository covers a part of
it (RSI, EMA, SMA, candle prices, N-candle highs and lows) and refuses any rule it cannot run.

## Licence

Apache-2.0
