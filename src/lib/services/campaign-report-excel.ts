/**
 * Professional Excel campaign report (2026-12-25).
 *
 * The old single-campaign CSV export carried 31 columns: 13 campaign-level
 * fields repeated on every row, Diagnostic Code duplicated as Diagnostic
 * Details, Detected Tech Stack duplicating Contact Option Found, and
 * always-empty columns (Domain Registration / Age, Last Website Edit Date,
 * Fields Detected). This module builds the replacement the owner approved
 * from a sample file:
 *
 * - "Summary" sheet: campaign identity + KPI table, stated once.
 * - "Results" sheet: one row per lead, only the columns that carry
 *   information, sorted DELIVERED first, Final Status color-coded,
 *   filters + frozen header + clickable website/contact links.
 *
 * `buildCampaignReportData` is pure and unit-tested; the ExcelJS writer is
 * dynamically imported so the library only loads when a report is exported.
 * The CSV and PDF exports remain available unchanged.
 */

import { classifyFailure } from './failure-reason';

export type CampaignReportCampaign = {
  name?: string | null;
  id?: string | null;
  date?: string | null;
  status?: string | null;
  prospects?: number | null;
  reached?: number | null;
  dryRunCompleted?: number | null;
  failed?: number | null;
  noContactPage?: number | null;
  captchaBlocked?: number | null;
  replied?: number | null;
};

export type CampaignReportRow = {
  index: number;
  company: string;
  website: string;
  contactPage: string;
  finalStatus: string;
  verification: string;
  reason: string;
  stage: string;
  diagnostic: string;
  action: string;
  time: string;
};

export type CampaignReportData = {
  campaignName: string;
  campaignId: string;
  createdDate: string;
  status: string;
  kpis: Array<{ label: string; value: string }>;
  rows: CampaignReportRow[];
};

const STATUS_ORDER: Record<string, number> = {
  DELIVERED: 0,
  DRY_RUN_COMPLETED: 1,
  REVIEW: 2,
  CAPTCHA_REVIEW: 2,
  FAILED: 3,
  SUBMIT_FAILED: 3,
  'NO-FORM': 4,
  NO_CONTACT_PAGE: 4,
  UNREACHABLE: 5,
  SKIPPED: 6,
  PENDING: 7,
};

const text = (value: unknown, fallback = ''): string => {
  if (value === null || value === undefined) return fallback;
  const s = String(value).trim();
  return s && s !== 'undefined' && s !== 'NaN' ? s : fallback;
};

export function buildCampaignReportData(
  camp: CampaignReportCampaign,
  auditLogs: any[],
): CampaignReportData {
  const prospects = camp.prospects || 0;
  const delivered = camp.reached || 0;
  const dryRun = camp.dryRunCompleted || 0;
  const failed = camp.failed || 0;
  const noPage = camp.noContactPage || 0;
  const captcha = camp.captchaBlocked || 0;
  const pending = Math.max(0, prospects - delivered - dryRun - failed - noPage - captcha);
  const replied = camp.replied || 0;
  const yieldPct = prospects > 0 ? Math.round((delivered / prospects) * 100) : 0;

  const logs = Array.isArray(auditLogs) ? auditLogs : [];
  const sorted = logs
    .map((log, i) => ({ log, i }))
    .sort((a, b) => {
      const sa = STATUS_ORDER[text(a.log?.finalStatus ?? a.log?.status, 'PENDING').toUpperCase()] ?? 9;
      const sb = STATUS_ORDER[text(b.log?.finalStatus ?? b.log?.status, 'PENDING').toUpperCase()] ?? 9;
      return sa - sb || a.i - b.i;
    })
    .map(({ log }) => log);

  const rows: CampaignReportRow[] = sorted.map((log: any, i: number) => {
    const failure = classifyFailure({
      finalStatus: log?.finalStatus ?? log?.status,
      submissionStatus: log?.submissionStatus,
      successVerification: log?.successVerification,
      code: log?.code,
      details: log?.details,
    });
    return {
      index: i + 1,
      company: text(log?.companyName, '—'),
      website: text(log?.domain, 'N/A'),
      contactPage: text(log?.url, 'N/A'),
      finalStatus: text(log?.finalStatus ?? log?.status, 'PENDING'),
      verification: text(log?.successVerification, 'NOT_CHECKED'),
      reason: failure.reason,
      stage: failure.stage,
      diagnostic: text(log?.details) || text(log?.code),
      action: failure.action,
      time: text(log?.time, 'N/A'),
    };
  });

  return {
    campaignName: text(camp.name, 'Campaign'),
    campaignId: text(camp.id),
    createdDate: text(camp.date),
    status: text(camp.status, 'DRAFT').toUpperCase(),
    kpis: [
      { label: 'Total Prospects', value: String(prospects) },
      { label: 'Delivered (Sent)', value: String(delivered) },
      { label: 'Dry Run Completed', value: String(dryRun) },
      { label: 'Failed Submissions', value: String(failed) },
      { label: 'No Contact Page Found', value: String(noPage) },
      { label: 'CAPTCHA / Review Required', value: String(captcha) },
      { label: 'Pending', value: String(pending) },
      { label: 'Replied', value: String(replied) },
      { label: 'Success Yield', value: `${yieldPct}%` },
    ],
    rows,
  };
}

const NAVY = 'FF1F3864';
const BLUE = 'FF2E75B6';
const LIGHT = 'FFD9E2F3';
const GREY = 'FFF2F2F2';
const WHITE = 'FFFFFFFF';
const BORDER_COLOR = 'FFB4C6E7';

const STATUS_FILL: Record<string, string> = {
  DELIVERED: 'FFC6EFCE',
  DRY_RUN_COMPLETED: 'FFDDEBF7',
  REVIEW: 'FFFFEB9C',
  CAPTCHA_REVIEW: 'FFFFEB9C',
  FAILED: 'FFFFC7CE',
  SUBMIT_FAILED: 'FFFFC7CE',
  'NO-FORM': 'FFE7E6E6',
  NO_CONTACT_PAGE: 'FFE7E6E6',
  UNREACHABLE: 'FFE7E6E6',
  SKIPPED: 'FFE7E6E6',
  PENDING: 'FFE7E6E6',
};

const STATUS_FONT: Record<string, string> = {
  DELIVERED: 'FF1E7B34',
  DRY_RUN_COMPLETED: 'FF1F4E79',
  REVIEW: 'FF9C6500',
  CAPTCHA_REVIEW: 'FF9C6500',
  FAILED: 'FF9C0006',
  SUBMIT_FAILED: 'FF9C0006',
  'NO-FORM': 'FF595959',
  NO_CONTACT_PAGE: 'FF595959',
  UNREACHABLE: 'FF595959',
  SKIPPED: 'FF595959',
  PENDING: 'FF595959',
};

export async function downloadCampaignExcelReport(
  camp: CampaignReportCampaign,
  auditLogs: any[],
): Promise<void> {
  const data = buildCampaignReportData(camp, auditLogs);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const thin = { style: 'thin' as const, color: { argb: BORDER_COLOR } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  const solid = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });

  // ---------- Summary sheet ----------
  const ws = wb.addWorksheet('Summary');
  ws.properties.tabColor = { argb: NAVY };
  ws.columns = [{ width: 34 }, { width: 30 }];

  ws.mergeCells('A1:B1');
  const title = ws.getCell('A1');
  title.value = 'Campaign Report — Summary';
  title.font = { size: 16, bold: true, color: { argb: WHITE } };
  title.fill = solid(NAVY);
  title.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(1).height = 30;

  const info: Array<[string, string]> = [
    ['Campaign Name', data.campaignName],
    ['Campaign ID', data.campaignId],
    ['Created Date', data.createdDate],
    ['Status', data.status],
  ];
  let r = 3;
  for (const [label, value] of info) {
    const a = ws.getCell(r, 1);
    const b = ws.getCell(r, 2);
    a.value = label;
    b.value = value;
    a.font = { bold: true, color: { argb: NAVY } };
    a.fill = solid(LIGHT);
    a.border = border;
    b.border = border;
    a.alignment = { vertical: 'middle' };
    b.alignment = { vertical: 'middle' };
    ws.getRow(r).height = 20;
    r += 1;
  }

  r += 1;
  ws.mergeCells(`A${r}:B${r}`);
  const overview = ws.getCell(r, 1);
  overview.value = 'Results Overview';
  overview.font = { size: 13, bold: true, color: { argb: WHITE } };
  overview.fill = solid(BLUE);
  overview.alignment = { vertical: 'middle' };
  ws.getRow(r).height = 26;
  r += 1;

  data.kpis.forEach((kpi, i) => {
    const a = ws.getCell(r, 1);
    const b = ws.getCell(r, 2);
    a.value = kpi.label;
    b.value = kpi.value;
    if (i % 2 === 0) {
      a.fill = solid(GREY);
      b.fill = solid(GREY);
    }
    if (kpi.label === 'Delivered (Sent)') b.font = { bold: true, size: 12, color: { argb: 'FF1E7B34' } };
    if (kpi.label === 'Success Yield') b.font = { bold: true, size: 12 };
    a.border = border;
    b.border = border;
    a.alignment = { vertical: 'middle' };
    b.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(r).height = 20;
    r += 1;
  });

  ws.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1, printTitlesRow: '1:1' };

  // ---------- Results sheet ----------
  const rs = wb.addWorksheet('Results');
  rs.properties.tabColor = { argb: BLUE };
  const headers = ['#', 'Company', 'Website', 'Contact Page', 'Final Status', 'Verification',
    'Reason', 'Stage', 'Diagnostic', 'Suggested Action', 'Time'];
  const widths = [5, 26, 30, 38, 16, 18, 24, 13, 62, 42, 11];
  rs.columns = widths.map((width) => ({ width }));

  headers.forEach((h, i) => {
    const cell = rs.getCell(1, i + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: WHITE } };
    cell.fill = solid(NAVY);
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = border;
  });
  rs.getRow(1).height = 28;

  data.rows.forEach((row, i) => {
    const rIdx = i + 2;
    const values: Array<string | number> = [
      row.index, row.company, row.website, row.contactPage, row.finalStatus,
      row.verification, row.reason, row.stage, row.diagnostic, row.action, row.time,
    ];
    const lines = Math.max(1, Math.ceil((row.diagnostic || '').length / 62));
    rs.getRow(rIdx).height = Math.min(120, Math.max(30, lines * 15));
    values.forEach((v, j) => {
      const cell = rs.getCell(rIdx, j + 1);
      cell.value = v;
      cell.border = border;
      cell.alignment = {
        vertical: 'middle',
        wrapText: true,
        horizontal: [0, 4, 5, 7, 10].includes(j) ? 'center' : 'left',
      };
      if (j === 4) {
        const st = row.finalStatus.toUpperCase();
        if (STATUS_FILL[st]) cell.fill = solid(STATUS_FILL[st]);
        cell.font = { bold: true, color: { argb: STATUS_FONT[st] || 'FF000000' } };
      }
      if ((j === 2 || j === 3) && typeof v === 'string' && v.startsWith('http')) {
        cell.value = { text: v, hyperlink: v };
        cell.font = { color: { argb: BLUE }, underline: true };
      }
    });
  });

  if (data.rows.length > 0) {
    rs.autoFilter = { from: 'A1', to: `K${data.rows.length + 1}` };
  }
  rs.views = [{ state: 'frozen', ySplit: 1 }];
  rs.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const sanitizedName = data.campaignName.replace(/[^a-zA-Z0-9]/g, '_');
  link.setAttribute('download', `${sanitizedName}_Outreach_Report.xlsx`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
