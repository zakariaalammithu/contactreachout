import { describe, expect, it } from 'vitest';
import { mergeLeadPersonalizationFields } from '../src/lib/services/lead-personalization-fields';

describe('mergeLeadPersonalizationFields', () => {
  it('merges first-class personalization columns into custom_fields', () => {
    const lead = {
      title: 'VP of Sales',
      personLinkedinUrl: 'https://linkedin.com/in/jane',
      companyLinkedinUrl: 'https://linkedin.com/company/acme',
      personalizedOpeningLine: 'Loved your recent product launch.',
      problemParagraph: 'Teams like yours struggle with X.',
      pitch: 'We solve X with Y.',
      cta: 'Worth a 15-minute call?',
      custom_fields: { custom_1: 'keep-me' },
    };
    const merged = mergeLeadPersonalizationFields(lead);
    expect(merged.custom_1).toBe('keep-me');
    expect(merged.title).toBe('VP of Sales');
    expect(merged.personLinkedinUrl).toBe('https://linkedin.com/in/jane');
    expect(merged.companyLinkedinUrl).toBe('https://linkedin.com/company/acme');
    expect(merged.personalizedOpeningLine).toBe('Loved your recent product launch.');
    expect(merged.problemParagraph).toBe('Teams like yours struggle with X.');
    expect(merged.pitch).toBe('We solve X with Y.');
    expect(merged.cta).toBe('Worth a 15-minute call?');
  });

  it('never overwrites a value already present in custom_fields', () => {
    const lead = {
      pitch: 'top-level pitch value',
      custom_fields: { pitch: 'explicit custom field wins' },
    };
    const merged = mergeLeadPersonalizationFields(lead);
    expect(merged.pitch).toBe('explicit custom field wins');
  });

  it('supports customFields (camelCase) as the base bag', () => {
    const lead = { cta: 'Book a demo', customFields: { custom_2: 'x' } };
    const merged = mergeLeadPersonalizationFields(lead);
    expect(merged.custom_2).toBe('x');
    expect(merged.cta).toBe('Book a demo');
  });

  it('is defensive against missing or malformed input', () => {
    expect(mergeLeadPersonalizationFields(null)).toEqual({});
    expect(mergeLeadPersonalizationFields(undefined)).toEqual({});
    expect(mergeLeadPersonalizationFields({})).toEqual({});
  });

  it('ignores blank/whitespace-only source values', () => {
    const lead = { title: '   ', pitch: '', custom_fields: {} };
    const merged = mergeLeadPersonalizationFields(lead);
    expect(merged.title).toBeUndefined();
    expect(merged.pitch).toBeUndefined();
  });
});
