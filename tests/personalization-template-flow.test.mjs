import { describe, it, expect } from 'vitest';
import { mergeLeadPersonalizationFields } from '../src/lib/services/lead-personalization-fields.ts';
import { interpolateTemplate } from '../src/lib/services/template-engine.ts';

describe('personalization fields reach the Template Engine end-to-end', () => {
  it('resolves {{pitch}}/{{cta}}/{{personalizedOpeningLine}} from a raw lead merged into custom_fields', () => {
    const rawLead = {
      firstName: 'Jane',
      companyName: 'Acme Co',
      personalizedOpeningLine: 'Loved your recent product launch.',
      problemParagraph: 'Many teams struggle with slow onboarding.',
      pitch: 'We cut onboarding time in half.',
      cta: 'Worth a 15-minute call this week?',
    };
    const lead = { ...rawLead, custom_fields: mergeLeadPersonalizationFields(rawLead) };

    const output = interpolateTemplate(
      'Hi {{first_name}}, {{icebreaker}} {{problemParagraph}} {{pitch}} {{cta}}',
      lead
    );

    expect(output).toContain('Jane');
    expect(output).toContain('Loved your recent product launch.');
    expect(output).toContain('Many teams struggle with slow onboarding.');
    expect(output).toContain('We cut onboarding time in half.');
    expect(output).toContain('Worth a 15-minute call this week?');
  });

  it('falls back to a neutral greeting and blank custom fields when personalization is missing, without breaking the message', () => {
    const rawLead = { companyName: 'Acme Co' };
    const lead = { ...rawLead, custom_fields: mergeLeadPersonalizationFields(rawLead) };

    const output = interpolateTemplate('Hi {{first_name}}, {{pitch}} {{cta}}', lead);

    expect(output).toContain('Hi there,');
    expect(output).not.toContain('undefined');
    expect(output).not.toContain('null');
  });

  it('a pre-existing custom_fields.pitch/cta (e.g. set by an earlier merge) survives re-merging and still resolves', () => {
    const rawLead = {
      custom_fields: { pitch: 'Already-set pitch', cta: 'Already-set CTA' },
    };
    // mergeLeadPersonalizationFields() must never overwrite an existing
    // custom_fields value — confirmed at the unit level in
    // lead-personalization-fields.test.mjs; re-checked here end-to-end.
    const merged = mergeLeadPersonalizationFields(rawLead);
    expect(merged.pitch).toBe('Already-set pitch');
    expect(merged.cta).toBe('Already-set CTA');

    const lead = { ...rawLead, custom_fields: merged };
    const output = interpolateTemplate('{{pitch}} / {{cta}}', lead);
    expect(output).toBe('Already-set pitch / Already-set CTA');
  });
});
