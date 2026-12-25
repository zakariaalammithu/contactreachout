import { describe, expect, it } from 'vitest';
import { buildCampaignReportData } from '@/lib/services/campaign-report-excel';

const camp = {
  name: 'New Campaign 23',
  id: 'camp-1798137735986',
  date: '25 Dec 2026',
  status: 'paused',
  prospects: 9,
  reached: 1,
  dryRunCompleted: 0,
  failed: 2,
  noContactPage: 2,
  captchaBlocked: 4,
  replied: 0,
};

const logs = [
  {
    companyName: 'Roll Mobility',
    domain: 'https://rollmobility.com',
    url: 'https://rollmobility.com/support',
    finalStatus: 'FAILED',
    submissionStatus: 'FAILED',
    successVerification: 'FAILED',
    code: 'Worker did not provide verified success evidence.',
    details: 'Worker did not provide verified success evidence. [worker evidence: why: The form posted (status 429)]',
    time: '15:46:53',
  },
  {
    companyName: 'Mobility Labs',
    domain: 'https://mobility-labs.com',
    url: 'https://mobility-labs.com/contact',
    finalStatus: 'DELIVERED',
    submissionStatus: 'DELIVERED',
    successVerification: 'VERIFIED_HTTP_200',
    code: 'Thanks for reaching out',
    details: 'Thanks for reaching out',
    time: '15:44:01',
  },
  {
    domain: 'https://assistlist.ca',
    url: 'https://assistlist.ca',
    finalStatus: 'NO-FORM',
    submissionStatus: 'NO-FORM',
    successVerification: 'NOT_FOUND',
    code: 'No contact page with a static form was verified via fetch probing',
    details: '',
    time: '15:45:56',
  },
  {
    companyName: 'Vital Mobility',
    domain: 'https://vitalmobility.ca',
    url: 'https://vitalmobility.ca/contact',
    finalStatus: 'REVIEW',
    submissionStatus: 'REVIEW',
    successVerification: 'REVIEW',
    code: 'The target page shows a CAPTCHA / bot challenge, so the submission was not attempted.',
    details: 'The target page shows a CAPTCHA / bot challenge, so the submission was not attempted.',
    time: '18:43:23',
  },
];

describe('buildCampaignReportData', () => {
  it('builds the summary KPIs once, with pending derived and yield rounded', () => {
    const data = buildCampaignReportData(camp, logs);
    expect(data.campaignName).toBe('New Campaign 23');
    expect(data.status).toBe('PAUSED');
    expect(data.kpis).toEqual([
      { label: 'Total Prospects', value: '9' },
      { label: 'Delivered (Sent)', value: '1' },
      { label: 'Dry Run Completed', value: '0' },
      { label: 'Failed Submissions', value: '2' },
      { label: 'No Contact Page Found', value: '2' },
      { label: 'CAPTCHA / Review Required', value: '4' },
      { label: 'Pending', value: '0' },
      { label: 'Replied', value: '0' },
      { label: 'Success Yield', value: '11%' },
    ]);
  });

  it('sorts DELIVERED first, then REVIEW, FAILED, NO-FORM, keeping original order inside a group', () => {
    const data = buildCampaignReportData(camp, logs);
    expect(data.rows.map((r) => r.finalStatus)).toEqual(['DELIVERED', 'REVIEW', 'FAILED', 'NO-FORM']);
    expect(data.rows.map((r) => r.index)).toEqual([1, 2, 3, 4]);
    expect(data.rows[0].website).toBe('https://mobility-labs.com');
    expect(data.rows[0].reason).toBe('Delivered');
    expect(data.rows[0].verification).toBe('VERIFIED_HTTP_200');
  });

  it('carries the company name and falls back to a dash when missing', () => {
    const data = buildCampaignReportData(camp, logs);
    expect(data.rows[0].company).toBe('Mobility Labs');
    expect(data.rows.find((r) => r.website.includes('assistlist'))?.company).toBe('—');
  });

  it('uses details as the diagnostic and falls back to code when details are empty', () => {
    const data = buildCampaignReportData(camp, logs);
    const noForm = data.rows.find((r) => r.finalStatus === 'NO-FORM');
    expect(noForm?.diagnostic).toBe('No contact page with a static form was verified via fetch probing');
    const failed = data.rows.find((r) => r.finalStatus === 'FAILED');
    expect(failed?.diagnostic).toContain('status 429');
  });

  it('handles empty logs and missing campaign fields without inventing data', () => {
    const data = buildCampaignReportData({}, []);
    expect(data.rows).toEqual([]);
    expect(data.campaignName).toBe('Campaign');
    expect(data.status).toBe('DRAFT');
    expect(data.kpis.find((k) => k.label === 'Success Yield')?.value).toBe('0%');
    expect(data.kpis.find((k) => k.label === 'Pending')?.value).toBe('0');
  });
});
