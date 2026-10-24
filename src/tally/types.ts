/**
 * Shared types for the Tally HTTP client layer.
 */

/**
 * One parsed line from a Tally financial report.
 *
 * lineOrder    : 1-based position within the report (matches DB line_order).
 * lineLabel    : Trimmed account name from DSPDISPNAME.
 * isGroupTotal : true when amount came from BSMAINAMT (group header);
 *                false when from PLSUBAMT or BSSUBAMT (detail line).
 * amountField  : Exact XML element name the value was read from
 *                ('BSMAINAMT', 'PLSUBAMT', or 'BSSUBAMT').
 * rawAmount    : Verbatim string from the XML element, or null if the element
 *                was empty. Never coerced to zero.
 */
export interface RawReportLine {
  lineOrder: number;
  lineLabel: string;
  isGroupTotal: boolean;
  amountField: string;
  rawAmount: string | null;
}

/**
 * Thrown when a network-level error prevents reaching Tally
 * (ECONNREFUSED, timeout, DNS failure, etc.).
 */
export class TallyConnectionError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'TallyConnectionError';
    Object.setPrototypeOf(this, TallyConnectionError.prototype);
  }
}

/**
 * Thrown when Tally returns an HTTP error status, a <RESPONSE> error
 * element, or a <LINEERROR> element — i.e. a well-formed response that
 * reports failure.
 */
export class TallyResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TallyResponseError';
    Object.setPrototypeOf(this, TallyResponseError.prototype);
  }
}

/**
 * Thrown when the XML response cannot be parsed into the expected structure.
 */
export class TallyParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TallyParseError';
    Object.setPrototypeOf(this, TallyParseError.prototype);
  }
}
