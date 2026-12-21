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

const lead = { id: 'lead-dup-1', website: 'https://example.com', company_name: 'Example Co' };

function request(overrides = {}) {
  return new NextRequest('http://test.local/api/campaigns/process', {
    method: 'POST',
    body: JSON.stringify({
      campaignId: 'camp-dup-1',
      campaignName: 'Test',
      lead,
      template: { subjectTemplate: 'Hi', bodyTemplate: 'Hello {{company_name}}' },
      options: {},
      ...overrides,
    }),
    headers: { 'content-type': 'application/json' },
  });
}

function deliveredResult() {
  return {
    finalStatus: 'SUCCESS',
    currentStage: 'FORM_SUBMISSION',
    discovery: { status: 'FOUND', contactPageUrl: 'https://example.com/contact' },
    detection: { selectedForm: { formSelector: '#contact' } },
    mapping: {},
    submission: { confirmationMessage: 'OK' },
    completedAt: new Date().toISOString(),
    totalDurationMs: 10,
  };
}

describe('process route: server-side duplicate-request guard', () => {
  beforeEach(() => {
    submissionRequestDedupe.clear();
    processLeadMock.mockReset();
    deductCreditsMock.mockReset();
    processLeadMock.mockResolvedValue(deliveredResult());
    deductCreditsMock.mockResolvedValue({ success: true, cost: 1, source: 'FREE', wallet: { totalCreditsAvailable: 99 } });
  });

  it('runs the pipeline and deducts credit once for a single request', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.telemetry.status).toBe('DELIVERED');
    expect(processLeadMock).toHaveBeenCalledTimes(1);
    expect(deductCreditsMock).toHaveBeenCalledTimes(1);
  });

  it('suppresses a second request for the same lead while the first is still in flight, never calling the pipeline a second time', async () => {
    // Start the first request but do not let it resolve yet.
    let resolveFirst;
    processLeadMock.mockReset();
    processLeadMock.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));

    const firstPromise = POST(request());
    // Let the first request's synchronous dedupe check/markInFlight run
    // before firing the second one.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const secondResponse = await POST(request());
    expect(secondResponse.status).toBe(200);
    const secondBody = await secondResponse.json();
    expect(secondBody.duplicateRequestSuppressed).toBe(true);
    expect(secondBody.telemetry.status).toBe('REVIEW');
    expect(secondBody.telemetry.code).toContain('DUPLICATE_REQUEST_IN_FLIGHT');

    resolveFirst(deliveredResult());
    const firstResponse = await firstPromise;
    expect(firstResponse.status).toBe(200);

    // The pipeline (and therefore the real form submission) ran exactly
    // once — the duplicate never reached it.
    expect(processLeadMock).toHaveBeenCalledTimes(1);
    expect(deductCreditsMock).toHaveBeenCalledTimes(1);
  });

  it('replays the cached result for a retry that arrives just after the first attempt finished, without deducting credit again', async () => {
    const first = await POST(request());
    expect(first.status).toBe(200);
    expect(deductCreditsMock).toHaveBeenCalledTimes(1);

    const second = await POST(request());
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.telemetry.status).toBe('DELIVERED');

    // The cached response was replayed — the pipeline and credit
    // deduction each ran only once, for the original request.
    expect(processLeadMock).toHaveBeenCalledTimes(1);
    expect(deductCreditsMock).toHaveBeenCalledTimes(1);
  });

  it('does not apply the duplicate guard to dry runs', async () => {
    await POST(request({ options: { dryRun: true } }));
    await POST(request({ options: { dryRun: true } }));
    expect(processLeadMock).toHaveBeenCalledTimes(2);
  });

  it('treats two different leads (even in the same campaign) as independent — no cross-lead blocking', async () => {
    await POST(request());
    const otherLeadResponse = await POST(request({ lead: { ...lead, id: 'lead-dup-2' } }));
    expect(otherLeadResponse.status).toBe(200);
    const body = await otherLeadResponse.json();
    expect(body.telemetry.status).toBe('DELIVERED');
    expect(processLeadMock).toHaveBeenCalledTimes(2);
  });
});
