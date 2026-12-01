export type TraceErrorReason = 'TIMEOUT' | 'BUDGET' | 'QUEUE_FULL' | 'UNAVAILABLE' | 'REPLAY'

export class TraceError extends Error {
  readonly reason: TraceErrorReason

  constructor(message: string, reason: TraceErrorReason) {
    super(message)
    this.name = new.target.name
    this.reason = reason
  }
}

export class TraceTimeoutError extends TraceError {
  constructor() {
    super('trace execution timeout', 'TIMEOUT')
  }
}

export class TraceBudgetError extends TraceError {
  constructor() {
    super('trace size limit exceeded', 'BUDGET')
  }
}

export class TraceQueueFullError extends TraceError {
  constructor() {
    super('trace queue full', 'QUEUE_FULL')
  }
}

export class TraceReplayError extends TraceError {
  constructor() {
    super('trace replay failed', 'REPLAY')
  }
}
