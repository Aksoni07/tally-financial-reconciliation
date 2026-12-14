
export interface RawReportLine {
  lineOrder: number;
  lineLabel: string;
  isGroupTotal: boolean;
  amountField: string;
  rawAmount: string | null;
  /** Chart-of-accounts group GUID this line resolves to, when validation has a linked chart to check against; absent/null otherwise. */
  guid?: string | null;
}


export class TallyConnectionError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'TallyConnectionError';
    Object.setPrototypeOf(this, TallyConnectionError.prototype);
  }
}


export class TallyResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TallyResponseError';
    Object.setPrototypeOf(this, TallyResponseError.prototype);
  }
}


export class TallyParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TallyParseError';
    Object.setPrototypeOf(this, TallyParseError.prototype);
  }
}
