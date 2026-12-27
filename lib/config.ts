export interface Network {
  name: 'testnet' | 'mainnet'
  rpcUrl: string
  passphrase: string
  registry: string
  explorer: string
  /** Record shown on the home page until others have more to show. */
  showcase: number
}

/** Public repository. The app hides the link when this is empty. */
export const SOURCE_URL = 'https://github.com/EnesDGN/tradora-registry'
export const SITE_URL = 'https://enesdgn.github.io/tradora-registry/'

export const TESTNET: Network = {
  name: 'testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: 'Test SDF Network ; September 2015',
  registry: 'CCO3Z6XUB2GM7G2TDRJ5ZZWDRSQJZL4YPSLMRAQ7N2J6LYOREL4WZ3CH',
  explorer: 'https://stellar.expert/explorer/testnet',
  showcase: 1,
}

/** Reflector prices carry 14 decimals. */
export const PRICE_DECIMALS = 14
/** Seconds between two oracle ticks. */
export const TICK = 300
/** Oracle ticks one transaction can check. Measured on testnet: 120 fit, 150 do not. */
export const MAX_TICKS = 80
