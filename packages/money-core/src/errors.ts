export type MoneyErrorCode =
  | 'AMOUNT_NOT_POSITIVE'
  | 'AMOUNT_OUT_OF_RANGE'
  | 'AMOUNT_NOT_INTEGER'
  | 'MONTHS_OUT_OF_RANGE'
  | 'INSTALLMENT_BELOW_UNIT'
  | 'INVALID_DATE'
  | 'INVALID_INSTALLMENT';

export class MoneyError extends Error {
  constructor(readonly code: MoneyErrorCode) {
    super(code);
    this.name = 'MoneyError';
  }
}
