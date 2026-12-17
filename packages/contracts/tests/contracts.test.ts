import { describe, expect, it } from 'vitest';
import {
  createProblemDetails,
  CursorPaginationQuerySchema,
  DependencyHealthStatusSchema,
  ExchangeRateStringSchema,
  MonetaryAmountStringSchema,
  MoneyContractSchema,
  NonNegativeMonetaryAmountStringSchema,
  OutboxEventEnvelopeSchema,
  paymentApprovalRuleSchema,
  ProblemDetailsSchema,
  QuantityStringSchema,
  RateFractionStringSchema,
  UnitPriceStringSchema,
} from '../src/index';

describe('@erp/contracts financial & API contracts', () => {
  it('compares payment reviewers as UUIDs even when the same ID has different casing', () => {
    const primaryId = '019b4a00-0faa-7000-8000-000000000001';
    const fallbackId = '019b4a00-0faa-7000-8000-000000000002';
    const valid = {
      kind: 'payment',
      primaryId,
      fallbackId,
      secondId: null,
      secondFrom: null,
      escalateAfterHours: 1,
      emailEnabled: true,
    };
    expect(
      paymentApprovalRuleSchema.parse({ ...valid, primaryId: primaryId.toUpperCase() }),
    ).toEqual(valid);
    expect(() =>
      paymentApprovalRuleSchema.parse({ ...valid, fallbackId: primaryId.toUpperCase() }),
    ).toThrow('Select different reviewers.');
    for (const reviewer of [primaryId, fallbackId]) {
      expect(() =>
        paymentApprovalRuleSchema.parse({
          ...valid,
          secondId: reviewer.toUpperCase(),
          secondFrom: '100',
        }),
      ).toThrow('Select different reviewers.');
    }
  });

  it('enforces exact NUMERIC(20,4) monetary strings and rejects numbers, negative zero, and overflow (MED-06)', () => {
    expect(MonetaryAmountStringSchema.safeParse('1250.50').success).toBe(true);
    expect(MonetaryAmountStringSchema.safeParse('-0.0025').success).toBe(true);
    expect(MonetaryAmountStringSchema.safeParse('0').success).toBe(true);
    expect(MonetaryAmountStringSchema.safeParse('0.0000').success).toBe(true);
    expect(MonetaryAmountStringSchema.safeParse('9999999999999999.9999').success).toBe(true);
    expect(MonetaryAmountStringSchema.safeParse('-9999999999999999.9999').success).toBe(true);

    // Raw JS numbers must be rejected
    expect(MonetaryAmountStringSchema.safeParse(1250.5).success).toBe(false);
    // Negative zero must be rejected
    expect(MonetaryAmountStringSchema.safeParse('-0').success).toBe(false);
    expect(MonetaryAmountStringSchema.safeParse('-0.0').success).toBe(false);
    expect(MonetaryAmountStringSchema.safeParse('-0.0000').success).toBe(false);
    // Precision/scale overflow rejected (17 integer digits or 5 fractional digits)
    expect(MonetaryAmountStringSchema.safeParse('10000000000000000.00').success).toBe(false);
    expect(MonetaryAmountStringSchema.safeParse('10.12345').success).toBe(false);
    // Scientific notation, leading zeros, currency symbols, whitespace rejected
    expect(MonetaryAmountStringSchema.safeParse('1e5').success).toBe(false);
    expect(MonetaryAmountStringSchema.safeParse('0010.00').success).toBe(false);
    expect(MonetaryAmountStringSchema.safeParse('RM10.00').success).toBe(false);
    expect(MonetaryAmountStringSchema.safeParse(' 10.00').success).toBe(false);

    expect(NonNegativeMonetaryAmountStringSchema.safeParse('0.00').success).toBe(true);
    expect(NonNegativeMonetaryAmountStringSchema.safeParse('-1.00').success).toBe(false);

    const money = MoneyContractSchema.parse({ amount: '99999.95', currency: 'MYR' });
    expect(money).toEqual({ amount: '99999.95', currency: 'MYR' });
  });

  it('enforces NUMERIC(20,6) unit prices, NUMERIC(18,6) quantities, and NUMERIC(10,6) rate fractions (MED-06)', () => {
    // Unit price: non-negative up to 14 integer + 6 fractional digits
    expect(UnitPriceStringSchema.safeParse('0').success).toBe(true);
    expect(UnitPriceStringSchema.safeParse('1234.567891').success).toBe(true);
    expect(UnitPriceStringSchema.safeParse('99999999999999.999999').success).toBe(true);
    expect(UnitPriceStringSchema.safeParse('100000000000000.000000').success).toBe(false);
    expect(UnitPriceStringSchema.safeParse('1.1234567').success).toBe(false);
    expect(UnitPriceStringSchema.safeParse('-1.00').success).toBe(false);
    expect(UnitPriceStringSchema.safeParse('-0.000000').success).toBe(false);
    expect(UnitPriceStringSchema.safeParse(123.45).success).toBe(false);

    // Quantity: signed NUMERIC(18,6), rejects negative zero
    expect(QuantityStringSchema.safeParse('0').success).toBe(true);
    expect(QuantityStringSchema.safeParse('-12.500000').success).toBe(true);
    expect(QuantityStringSchema.safeParse('999999999999.999999').success).toBe(true);
    expect(QuantityStringSchema.safeParse('-0').success).toBe(false);
    expect(QuantityStringSchema.safeParse('-0.000000').success).toBe(false);
    expect(QuantityStringSchema.safeParse('1.1234567').success).toBe(false);

    // Rate fraction: non-negative NUMERIC(10,6)
    expect(RateFractionStringSchema.safeParse('0.080000').success).toBe(true);
    expect(RateFractionStringSchema.safeParse('0').success).toBe(true);
    expect(RateFractionStringSchema.safeParse('-0.01').success).toBe(false);
    expect(RateFractionStringSchema.safeParse('0.1234567').success).toBe(false);
  });

  it('validates strictly positive exchange rate strings up to 10 decimals', () => {
    expect(ExchangeRateStringSchema.safeParse('4.4725000000').success).toBe(true);
    expect(ExchangeRateStringSchema.safeParse('0.0000000001').success).toBe(true);
    expect(ExchangeRateStringSchema.safeParse('0').success).toBe(false);
    expect(ExchangeRateStringSchema.safeParse('0.0000000000').success).toBe(false);
    expect(ExchangeRateStringSchema.safeParse('-4.47').success).toBe(false);
    expect(ExchangeRateStringSchema.safeParse('4.12345678901').success).toBe(false);
  });

  it('supports distinct "configured" vs "up" dependency health status (MED-01)', () => {
    expect(DependencyHealthStatusSchema.safeParse('configured').success).toBe(true);
    expect(DependencyHealthStatusSchema.safeParse('up').success).toBe(true);
    expect(DependencyHealthStatusSchema.safeParse('down').success).toBe(true);
    expect(DependencyHealthStatusSchema.safeParse('unconfigured').success).toBe(true);
    expect(DependencyHealthStatusSchema.safeParse('disabled').success).toBe(true);
  });

  it('creates RFC 9457 compliant Problem Details objects', () => {
    const problem = createProblemDetails({
      slug: 'validation-error',
      title: 'Validation Failed',
      status: 422,
      detail: 'Amount must be a decimal string.',
      instance: '/api/v1/journals',
      correlationId: 'corr-12345',
      code: 'VALIDATION_ERROR',
      errors: [{ field: 'amount', code: 'INVALID_TYPE', message: 'Expected string' }],
    });

    expect(ProblemDetailsSchema.safeParse(problem).success).toBe(true);
    expect(problem.type).toBe('https://erp.serimechan.com/problems/validation-error');
  });

  it('validates outbox event envelopes with SHA-256 payload hashes', () => {
    const valid = OutboxEventEnvelopeSchema.safeParse({
      eventId: '550e8400-e29b-41d4-a716-446655440000',
      tenantId: '550e8400-e29b-41d4-a716-446655440001',
      companyId: '550e8400-e29b-41d4-a716-446655440002',
      eventType: 'accounting.journal.posted',
      schemaVersion: 1,
      occurredAt: '2026-11-28T05:00:00.000Z',
      sourceModule: 'general-accounting',
      sourceId: 'JV-2026-000001',
      correlationId: 'req-abc-123',
      payloadHash: 'a'.repeat(64),
      payload: { journalId: 'JV-2026-000001' },
    });

    expect(valid.success).toBe(true);
  });

  it('bounds pagination limits strictly to <= 100', () => {
    expect(CursorPaginationQuerySchema.parse({}).limit).toBe(25);
    expect(CursorPaginationQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
  });
});
