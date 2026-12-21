import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const { processLeadMock, deductCreditsMock } = vi.hoisted(() => ({
  processLeadMock: vi.fn(),
  deductCreditsMock: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth/session', () => ({
  SessionManager: { getSessionFromRequest: () => ({ email: 'owner@example.test', userId: 'usr-owner-001' }) },
}));
vi.mock('@/lib/auth/auth-store', () => ({
  AuthStore: { getUserByEmail: () => undefined },
}));
vi.mock('@/lib/services/killswitch', () => ({ isSendingPaused: () => false }));
vi.mock('@/lib/services/subscription-service', () => ({ getSendingAccess: async () => ({ blocked: false }) }));
vi.mock('@/lib/services/profile-contact-service', () => ({ resolveAccountIdentity: async () => ({}) }));
vi.mock('@/lib/services/submission-verification', () => ({ isVerifiedFormSubmission: () => true }));
vi.mock('@/lib/persistence/identity', () => ({
  resolvePersistenceContext: async () => { throw new Error('no persistence in test'); },
}));
vi.mock('@/lib/services/processing-controls-service', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, validateSendingSchedule: () => ({ isWithinWindow: true }) };
});
vi.mock('@/lib/services/outreach-orchestrator', () => ({
  OutreachPipelineOrchestrator: { processLead: (...args) => processLeadMock(...args) },
}));
vi.mock('@/lib/services/credit-wallet-server-service', () => ({
  CreditWalletServerService: {
    getWalletForServer: async () => ({ totalCreditsAvailable: 100 }),
    deductCreditsForServer: (...args) => deductCreditsMock(...args),
  },
}));

const { submissionRequestDedupe } = await import('@/lib/services/submission-request-dedupe');
const { POST } = await import('@/app/api/campaigns/process/route');

function request(leadId) {
  return new NextRequest('http://test.local/api/campaigns/process', {
    method: 'POST',
    body: JSON.stringify({
      campaignId: 'camp-gate-1',
      campaignName: 'Test',
      lead: { id: leadId, website: 'https://example.com', company_name: 'Example Co' },
      template: { subjectTemplate: 'Hi', bodyTemplate: 'Hello {{company_name}}' },
      options: {},
    }),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  submissionRequestDedupe.clear();
  processLeadMock.mockReset();
  deductCreditsMock.mockReset();
  deductCreditsMock.mockResolvedValue({ success: true, cost: 1, source: 'FREE', wallet: { totalCreditsAvailable: 99 } });
});

describe('credit is deducted only for a verified DELIVERED outcome', () => {
  it('deducts credit for SUCCESS (DELIVERED)', async () => {
    processLeadMock.mockResolvedValue({
      finalStatus: 'SUCCESS',
      currentStage: 'FORM_SUBMISSION',
      discovery: { status: 'FOUND', contactPageUrl: 'https://example.com/contact' },
      detection: { selectedForm: { formSelector: '#contact' } },
      mapping: {},
      submission: { confirmationMessage: 'OK' },
    });
    const res = await POST(request('lead-delivered'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('DELIVERED');
    expect(deductCreditsMock).toHaveBeenCalledTimes(1);
  });

  it('never deducts credit for a CAPTCHA/anti-bot hold (REVIEW)', async () => {
    processLeadMock.mockResolvedValue({ finalStatus: 'CAPTCHA_DETECTED', currentStage: 'FORM_SUBMISSION' });
    const res = await POST(request('lead-captcha'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('REVIEW');
    expect(body.telemetry.isCaptchaChallenge).toBe(true);
    expect(deductCreditsMock).not.toHaveBeenCalled();
  });

  it('never deducts credit for an uncertain mapping (REVIEW_REQUIRED)', async () => {
    processLeadMock.mockResolvedValue({ finalStatus: 'REVIEW_REQUIRED', currentStage: 'FIELD_MAPPING' });
    const res = await POST(request('lead-review'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('REVIEW');
    expect(body.telemetry.isCaptchaChallenge).toBeFalsy();
    expect(deductCreditsMock).not.toHaveBeenCalled();
  });

  it('never deducts credit when no usable form was found (NO-FORM)', async () => {
    processLeadMock.mockResolvedValue({
      finalStatus: 'NO_CONTACT_PAGE',
      currentStage: 'CONTACT_PAGE_DISCOVERY',
      discovery: { status: 'NOT_FOUND' },
    });
    const res = await POST(request('lead-noform'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('NO-FORM');
    expect(deductCreditsMock).not.toHaveBeenCalled();
  });

  it('never deducts credit when the target site could not be reached (UNREACHABLE)', async () => {
    processLeadMock.mockResolvedValue({
      finalStatus: 'NAVIGATION_ERROR',
      currentStage: 'CONTACT_PAGE_DISCOVERY',
      discovery: { status: 'ERROR', errorMessage: 'ENOTFOUND example.com' },
    });
    const res = await POST(request('lead-unreachable'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('UNREACHABLE');
    expect(deductCreditsMock).not.toHaveBeenCalled();
  });

  it('never deducts credit for a generic submission failure (FAILED)', async () => {
    processLeadMock.mockResolvedValue({
      finalStatus: 'SUBMISSION_TIMEOUT',
      currentStage: 'FORM_SUBMISSION',
      submission: { errorMessage: 'Timed out waiting for confirmation' },
    });
    const res = await POST(request('lead-failed'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('FAILED');
    expect(deductCreditsMock).not.toHaveBeenCalled();
  });

  it('never deducts credit when the worker itself was unavailable (WORKER_UNAVAILABLE)', async () => {
    processLeadMock.mockResolvedValue({ finalStatus: 'WORKER_UNAVAILABLE', currentStage: 'CONTACT_PAGE_DISCOVERY' });
    const res = await POST(request('lead-worker-down'));
    const body = await res.json();
    expect(body.telemetry.status).toBe('WORKER_UNAVAILABLE');
    expect(deductCreditsMock).not.toHaveBeenCalled();
  });
});
