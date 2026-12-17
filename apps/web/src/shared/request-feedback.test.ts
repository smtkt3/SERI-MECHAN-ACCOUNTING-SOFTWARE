import { describe, expect, it } from 'vitest';
import { ApiError } from './api-error';
import { presentError } from './ui';

describe('workspace request feedback', () => {
  it('distinguishes throttling from an invalid workflow without implying a safe write retry', () => {
    for (const code of ['FAILED', 'REQUEST_FAILED']) {
      const message = presentError(new ApiError(429, code));
      expect(message).toContain('Wait a minute');
      expect(message).toContain('Check any recent saves');
    }
  });

  it('keeps permission and service errors separate from request limits', () => {
    expect(presentError(new ApiError(403, 'FAILED'))).toContain('denied');
    expect(presentError(new ApiError(503, 'FAILED'))).toContain('temporarily unavailable');
  });
});
