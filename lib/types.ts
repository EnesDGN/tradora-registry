export type Side = 'long' | 'short'
export type Phase = 'opening' | 'open' | 'closing'
export type ExitReason = 'target' | 'stop' | 'signal' | 'time' | 'unverified'
export type Status = 'running' | 'completed' | 'stopped_early'

export interface Terms {
  rulesHash: string
  asset: string
  costBps: number
  /** Tightest and widest stop any trade of this record may use. */
  minStopBps: number
  maxStopBps: number
  /** Seconds. */
  maxHold: number
  /** Unix seconds. */
  endsAt: number
}

/** All results are in R, the amount risked on one trade. */
export interface Score {
  trades: number
  wins: number
  unverified: number
  netR: number
  wonR: number
  lostR: number
  maxDrawdownR: number
}

export interface Record {
  id: number
  owner: string
  operator: string
  terms: Terms
  registeredAt: number
  status: Status
  finishedAt: number
  revealed: boolean
  started: number
  score: Score
}

export interface Position {
  no: number
  phase: Phase
  side: Side
  stopBps: number
  targetBps: number
  signalAt: number
  exitSignalAt: number
  entry: number
  entryAt: number
  cursor: number
}

export interface Trade {
  no: number
  side: Side
  stopBps: number
  targetBps: number
  signalAt: number
  entry: number
  entryAt: number
  /** Zero when the strategy never asked to leave. */
  exitSignalAt: number
  exit: number
  exitAt: number
  reason: ExitReason
  r: number
}

export interface Profile {
  registered: number
  completed: number
  stoppedEarly: number
}
