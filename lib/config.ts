export interface Network {
  name: 'testnet' | 'mainnet'
  rpcUrl: string
  passphrase: string
  registry: string
  explorer: string
}

export const TESTNET: Network = {
  name: 'testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: 'Test SDF Network ; September 2015',
  registry: 'CBXD3R4TQOK4SOPHAPE6NXAWFP7YEE5MIHZFEYMSROQGS2QHF5UWAEYA',
  explorer: 'https://stellar.expert/explorer/testnet',
}

/** Reflector prices carry 14 decimals. */
export const PRICE_DECIMALS = 14
/** Seconds between two oracle ticks. */
export const TICK = 300
/** Oracle ticks one transaction can check. Measured on testnet: 120 fit, 150 do not. */
export const MAX_TICKS = 80
