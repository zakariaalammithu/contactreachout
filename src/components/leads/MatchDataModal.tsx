'use client';

import React, { useState, useEffect } from 'react';
import { FileSpreadsheet, X, Check, Save } from 'lucide-react';
import { normalizeOptionalNumericField, suggestColumnMappings, processImportRows, validateRequiredImportMappings, buildImportSummary } from '@/lib/services/import-service';
import { findActiveLeadListNameConflict, generateUniqueLeadListName, normalizeLeadListName, StoredLeadList } from '@/lib/services/lead-list-service';
import { getExistingLeadDomains } from '@/lib/services/lead-dedupe';


export interface MatchDataModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileName: string;
  headers: string[];
  sampleRows: any[];
  allRawRows: any[];
  onImportSuccess: (importedLeads: any[], listInfo: any) => void;
}

const SYSTEM_FIELDS = [
  { label: '(do not import)', value: 'do_not_import' },
  { label: 'FIRST_NAME', value: 'first_name' },
  { label: 'LAST_NAME', value: 'last_name' },
  { label: 'TITLE', value: 'title' },
  { label: 'COMPANY', value: 'company_name' },
  { label: 'COMPANY KEYWORDS', value: 'company_keywords' },
  { label: 'EMPLOYEES', value: 'employees' },
  { label: 'ANNUAL REVENUE', value: 'annual_revenue' },
  { label: 'EMAIL', value: 'email' },
  { label: 'PHONE', value: 'phone' },
  { label: 'INDUSTRY', value: 'industry' },
  { label: 'WWW / WEBSITE', value: 'website' },
  { label: 'PERSON_LINKEDIN', value: 'person_linkedin_url' },
  { label: 'COMPANY_LINKEDIN', value: 'company_linkedin_url' },
  { label: 'CITY', value: 'city' },
  { label: 'STATE', value: 'state' },
  { label: 'COUNTRY', value: 'country' },
  { label: 'CUSTOM 1', value: 'custom_1' },
  { label: 'CUSTOM 2', value: 'custom_2' },
  { label: 'CUSTOM 3', value: 'custom_3' },
  { label: 'CUSTOM 4', value: 'custom_4' },
  { label: 'CUSTOM 5', value: 'custom_5' },
  { label: 'CUSTOM 6', value: 'custom_6' },
  { label: 'CUSTOM 7', value: 'custom_7' },
  { label: 'CUSTOM 8', value: 'custom_8' },
  { label: 'CUSTOM 9', value: 'custom_9' },
  { label: 'CUSTOM 10', value: 'custom_10' },
];

export function MatchDataModal({
  isOpen,
  onClose,
  fileName,
  headers,
  sampleRows,
  allRawRows,
  onImportSuccess,
}: MatchDataModalProps) {
  const [columnMappings, setColumnMappings] = useState<Record<string, string>>({});
  // OFF by default: the parser already treats the file's first row as
  // the header, so allRawRows holds data rows only. Leaving this on
  // silently drops the first real lead (2026-11-13: a 5-row file showed
  // 3 leads — the first row was eaten here, the 5th was a domain
  // duplicate). Only tick it when the first DATA row itself repeats
  // the header row.
  const [ignoreFirstRow, setIgnoreFirstRow] = useState(false);
  const [updateExistingCrm, setUpdateExistingCrm] = useState(false);
  const [listName, setListName] = useState('');
  const [folderName, setFolderName] = useState('Default');
  const [selectedTag, setSelectedTag] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [listNameError, setListNameError] = useState('');

  useEffect(() => {
    if (isOpen && headers && headers.length > 0) {
      const rawBaseName = fileName ? fileName.replace(/\.[^/.]+$/, '') : 'Lead List';
      let autoUniqueName = rawBaseName;
      try {
        const storedLists = JSON.parse(localStorage.getItem('user_lead_lists') || '[]');
        const activeAccount = (localStorage.getItem('active_account_email') || '').trim().toLowerCase();
        autoUniqueName = generateUniqueLeadListName(
          Array.isArray(storedLists) ? (storedLists as StoredLeadList[]) : [],
          rawBaseName,
          activeAccount,
        );
      } catch {
        autoUniqueName = rawBaseName;
      }
      setListName(autoUniqueName);
      setListNameError(validateListName(autoUniqueName));
      const suggested = suggestColumnMappings(headers);


      // Map headers to system field value
      const initialMap: Record<string, string> = {};
      headers.forEach((h) => {
        const found = Object.entries(suggested).find(([sysKey, origHeader]) => origHeader === h);
        if (found) {
          initialMap[h] = found[0];
        } else {
          // Custom mapping fallbacks
          const hLower = h.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (hLower.includes('first')) initialMap[h] = 'first_name';
          else if (hLower.includes('last')) initialMap[h] = 'last_name';
          else if (hLower.includes('companykeywords') || hLower.includes('keywordscompany')) initialMap[h] = 'company_keywords';
          else if (hLower === 'employees' || hLower === 'employee' || hLower.includes('employeecount') || hLower.includes('numberofemployees') || hLower.includes('headcount')) initialMap[h] = 'employees';
          else if (hLower.includes('annualrevenue') || hLower.includes('annualsales') || hLower.includes('yearlyrevenue') || hLower.includes('annualturnover')) initialMap[h] = 'annual_revenue';
          else if (hLower.includes('company')) initialMap[h] = 'company_name';
          else if (hLower.includes('email') || hLower.includes('mail')) initialMap[h] = 'email';
          else if (hLower.includes('title') || hLower.includes('role')) initialMap[h] = 'title';
          else if (hLower.includes('website') || hLower.includes('domain') || hLower.includes('site')) initialMap[h] = 'website';
          else if (hLower.includes('industry')) initialMap[h] = 'industry';
          else if (hLower.includes('city')) initialMap[h] = 'city';
          else if (hLower.includes('state')) initialMap[h] = 'state';
          else if (hLower.includes('country')) initialMap[h] = 'country';
          else if (hLower.includes('phone') || hLower.includes('mobile')) initialMap[h] = 'phone';
          else if (hLower.includes('custom1') || hLower.includes('opening')) initialMap[h] = 'custom_1';
          else if (hLower.includes('custom2') || hLower.includes('problem')) initialMap[h] = 'custom_2';
          else if (hLower.includes('custom3') || hLower.includes('pitch')) initialMap[h] = 'custom_3';
          else if (hLower.includes('custom4') || hLower.includes('cta')) initialMap[h] = 'custom_4';
          else if (hLower.includes('custom5')) initialMap[h] = 'custom_5';
          else if (hLower.includes('custom6')) initialMap[h] = 'custom_6';
          else if (hLower.includes('custom7')) initialMap[h] = 'custom_7';
          else if (hLower.includes('custom8')) initialMap[h] = 'custom_8';
          else if (hLower.includes('custom9')) initialMap[h] = 'custom_9';
          else if (hLower.includes('custom10')) initialMap[h] = 'custom_10';
          else initialMap[h] = 'do_not_import';
        }
      });
      // Suggestions are advisory only. Enforce the same one-to-one rule here
      // before the dialog renders so duplicate automatic mappings cannot
      // overwrite a previously selected source during import.
      const claimedSystemFields = new Set<string>();
      headers.forEach((h) => {
        const field = initialMap[h];
        if (!field || field === 'do_not_import') return;
        if (claimedSystemFields.has(field)) initialMap[h] = 'do_not_import';
        else claimedSystemFields.add(field);
      });
      setColumnMappings(initialMap);
    }
  }, [isOpen, headers, fileName]);

  if (!isOpen) return null;

  const validateListName = (candidateName: string): string => {
    if (!normalizeLeadListName(candidateName)) return 'Please enter a list name.';

    try {
      const storedLists = JSON.parse(localStorage.getItem('user_lead_lists') || '[]');
      const activeAccount = (localStorage.getItem('active_account_email') || '').trim().toLowerCase();
      const conflict = findActiveLeadListNameConflict(
        Array.isArray(storedLists) ? storedLists as StoredLeadList[] : [],
        candidateName,
        activeAccount,
      );
      return conflict ? `List name "${candidateName.trim()}" already exists. Please choose a different name.` : '';
    } catch {
      return 'Unable to validate the list name. Please try again.';
    }
  };

  const handleFieldSelect = (header: string, sysValue: string) => {
    setColumnMappings((prev) => {
      const next = { ...prev, [header]: sysValue };
      // A source header may only populate one canonical field, and a canonical
      // field may only have one source header. This prevents silent overwrite
      // when users correct an automatically suggested mapping.
      if (sysValue && sysValue !== 'do_not_import') {
        Object.keys(next).forEach((otherHeader) => {
          if (otherHeader !== header && next[otherHeader] === sysValue) next[otherHeader] = 'do_not_import';
        });
      }
      return next;
    });
  };

  const handleExecuteImport = () => {
    // Re-read persisted active lists at submit time so a stale dialog cannot
    // create a duplicate after another import has completed.
    const nameError = validateListName(listName);
    if (nameError) {
      setListNameError(nameError);
      return;
    }
    const activeAccount = (localStorage.getItem('active_account_email') || '').trim().toLowerCase();
    // Re-construct mapping object expected by processImportRows (moved
    // before validation so the required-columns gate can read it).
    const mappingObj: any = {
      first_name: '',
      last_name: '',
      title: '',
      company_name: '',
      company_keywords: '',
      employees: '',
      annual_revenue: '',
      email: '',
      industry: '',
      person_linkedin_url: '',
      website: '',
      company_linkedin_url: '',
      city: '',
      state: '',
      country: '',
      phone: '',
      custom_1: '',
      custom_2: '',
      custom_3: '',
      custom_4: '',
      custom_5: '',
      custom_6: '',
      custom_7: '',
      custom_8: '',
      custom_9: '',
      custom_10: '',
    };

    Object.entries(columnMappings).forEach(([header, sysVal]) => {
      if (sysVal && sysVal !== 'do_not_import') {
        mappingObj[sysVal] = header;
      }
    });

    // Website AND Company Name are both required: a lead without either
    // can never send, so the import is refused here instead of failing
    // every lead later at campaign start.
    const validationError = validateRequiredImportMappings(mappingObj, allRawRows);
    if (validationError) {
      alert(validationError);
      return;
    }
    setIsSubmitting(true);
    try {

      // The toggle must actually skip the first row (e.g. a repeated
      // header row in a headerless export). Previously both branches
      // used allRawRows, so the toggle did nothing.
      const rowsToProcess = ignoreFirstRow ? allRawRows.slice(1) : allRawRows;
      // Dedupe against domains already saved from a previous import, not
      // just within this file — otherwise re-importing the same list (or
      // an overlapping one) silently doubled the lead count.
      const existingDomains = typeof window !== 'undefined' ? getExistingLeadDomains(localStorage) : new Set<string>();
      const result = processImportRows(rowsToProcess, mappingObj, existingDomains);

      // Zero valid leads must import NOTHING. Previously the code fell
      // through to the raw unmapped rows, importing unvalidated data
      // the user never mapped.
      if (!result.validLeads || result.validLeads.length === 0) {
        alert('No valid leads found in this file with the current column mapping. Please map a Website column and check that at least one row has a website, then try again.');
        return;
      }

      const rawRowsToUse = result.validLeads;

      const generatedListId = `list-${Date.now()}`;
      const generatedListName = listName.trim();

      const validLeads = rawRowsToUse.map((ld: any, idx: number) => {
        const keys = Object.keys(ld);
        const findVal = (terms: string[]) => {
          for (const k of keys) {
            const kl = k.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (terms.some((t) => kl.includes(t))) {
              const val = ld[k];
              if (val !== undefined && val !== null && String(val).trim()) {
                return String(val).trim();
              }
            }
          }
          return '';
        };

        const getCustomVal = (sysKey: string) => {
          const mappedHeader = mappingObj[sysKey];
          if (mappedHeader && ld[mappedHeader] !== undefined) {
            return String(ld[mappedHeader]).trim();
          }
          if (ld[sysKey] !== undefined) {
            return String(ld[sysKey]).trim();
          }
          const nested = ld.custom_fields || ld.customFields || {};
          if (nested[sysKey] !== undefined) return String(nested[sysKey] ?? '').trim();
          const normalizedTarget = sysKey.toLowerCase().replace(/[^a-z0-9]/g, '');
          const nestedEntry = Object.entries(nested).find(([key]) => key.toLowerCase().replace(/[^a-z0-9]/g, '') === normalizedTarget);
          if (nestedEntry) return String(nestedEntry[1] ?? '').trim();
          return '';
        };

        const mappedCompanyHeader = mappingObj.company_name;
        const mappedCompanyKeywordsHeader = mappingObj.company_keywords;
        const mappedWebsiteHeader = mappingObj.website;
        const mappedEmailHeader = mappingObj.email;
        const mappedFirstHeader = mappingObj.first_name;
        const mappedLastHeader = mappingObj.last_name;

        const rawCompany = (mappedCompanyHeader && ld[mappedCompanyHeader])
          ? String(ld[mappedCompanyHeader]).trim()
          : (ld.companyName || ld.company_name || findVal(['company', 'organization', 'business']) || '');
        const company = /^(http|www\.|target lead account|unknown company)/i.test(rawCompany) || /\.(com|org|net|io|co)$/i.test(rawCompany) ? '' : rawCompany;
        const companyKeywords = (mappedCompanyKeywordsHeader && ld[mappedCompanyKeywordsHeader] !== undefined)
          ? String(ld[mappedCompanyKeywordsHeader]).trim()
          : (ld.companyKeywords || ld.company_keywords || '');
        const employeeCount = normalizeOptionalNumericField(
          ld.employeeCount ?? ld.employee_count ?? ld.employees ?? getCustomVal('employees'),
          true,
        );
        const annualRevenue = normalizeOptionalNumericField(
          ld.annualRevenue ?? ld.annual_revenue ?? getCustomVal('annual_revenue'),
        );
        const customFields = { ...(ld.customFields || ld.custom_fields || {}) };
        if (employeeCount !== undefined) {
          customFields.employeeCount = employeeCount;
          // companySize is the existing template/detail field for a company's
          // headcount; keep it synchronized with the canonical import value.
          customFields.companySize = employeeCount;
        }
        if (annualRevenue !== undefined) customFields.annualRevenue = annualRevenue;

        const rawWeb = (mappedWebsiteHeader && ld[mappedWebsiteHeader])
          ? String(ld[mappedWebsiteHeader]).trim()
          : (ld.website || ld.domain || findVal(['website', 'domain', 'url', 'site', 'web']) || '');

        const email = (mappedEmailHeader && ld[mappedEmailHeader])
          ? String(ld[mappedEmailHeader]).trim()
          : (ld.email || findVal(['email', 'mail']) || '');

        const firstName = (mappedFirstHeader && ld[mappedFirstHeader])
          ? String(ld[mappedFirstHeader]).trim()
          : (ld.firstName || ld.first_name || findVal(['first', 'name', 'contact', 'person']) || '');

        const lastName = (mappedLastHeader && ld[mappedLastHeader])
          ? String(ld[mappedLastHeader]).trim()
          : (ld.lastName || ld.last_name || findVal(['last', 'surname']) || '');

        const c1 = getCustomVal('custom_1') || ld.personalized_opening_line || ld.personalizedOpeningLine || findVal(['opening', 'icebreaker']) || '';
        const c2 = getCustomVal('custom_2') || ld.problem_paragraph || ld.problemParagraph || findVal(['problem', 'pain']) || '';
        const c3 = getCustomVal('custom_3') || ld.pitch || findVal(['pitch', 'solution']) || '';
        const c4 = getCustomVal('custom_4') || ld.cta || findVal(['cta', 'action']) || '';
        const c5 = getCustomVal('custom_5');
        const c6 = getCustomVal('custom_6');
        const c7 = getCustomVal('custom_7');
        const c8 = getCustomVal('custom_8');
        const c9 = getCustomVal('custom_9');
        const c10 = getCustomVal('custom_10');

        return {
          id: `lead-${Date.now()}-${idx}`,
          companyName: company,
          company_name: company,
          companyKeywords,
          company_keywords: companyKeywords,
          employeeCount,
          employee_count: employeeCount,
          employees: employeeCount,
          companySize: employeeCount,
          annualRevenue,
          annual_revenue: annualRevenue,
          customFields,
          custom_fields: customFields,
          website: rawWeb,
          domain: rawWeb.replace(/^https?:\/\//i, '').replace(/\/.*$/, ''),
          email: email,
          firstName: firstName,
          first_name: firstName,
          lastName: lastName,
          last_name: lastName,
          phone: ld.phone || findVal(['phone', 'whatsapp', 'mobile', 'tel']) || '',
          title: ld.title || findVal(['title', 'position', 'role']) || '',
          industry: ld.industry || findVal(['industry', 'category']) || 'Services',
          city: ld.city || findVal(['city', 'location']) || '',
          state: ld.state || findVal(['state']) || '',
          country: ld.country || findVal(['country']) || '',
          custom_1: c1,
          custom_2: c2,
          custom_3: c3,
          custom_4: c4,
          custom_5: c5,
          custom_6: c6,
          custom_7: c7,
          custom_8: c8,
          custom_9: c9,
          custom_10: c10,
          personalizedOpeningLine: c1,
          problemParagraph: c2,
          pitch: c3,
          cta: c4,
          tag: selectedTag || '',
          folder: folderName || 'Default',
          status: 'UNCONTACTED',
          sourceFileName: fileName,
          source_file: fileName,
          file_name: fileName,
          listId: generatedListId,
          listName: generatedListName,
          ownerEmail: activeAccount,
          isNewlyImported: true,
          createdAt: new Date().toISOString(),
        };
      });

      const listInfo = {
        id: generatedListId,
        name: generatedListName,
        fileName: fileName,
        count: validLeads.length,
        uploadedAt: new Date().toISOString(),
        ownerEmail: activeAccount,
        // Skipped rows with their reasons, so the campaign page can
        // tell the user exactly which rows did not import and why.
        importSummary: buildImportSummary(result),
      };

      onImportSuccess(validLeads, listInfo);
      onClose();
    } catch (err: any) {
      alert(`Error processing import: ${err.message}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const sample1 = sampleRows[0] || {};
  const sample2 = sampleRows[1] || {};
  const sample3 = sampleRows[2] || {};

  return (
    <div className="fixed inset-0 z-50 bg-zinc-900 font-sans flex flex-col w-screen h-screen overflow-hidden animate-in fade-in duration-150">
      {/* Top Header Bar */}
      <div className="flex items-center justify-between px-8 py-4 bg-zinc-950 border-b border-zinc-800 shadow-2xs shrink-0 z-10">
        <div className="flex items-center gap-4">
          <div className="h-10 w-10 rounded-2xl bg-blue-950 border border-blue-900 flex items-center justify-center text-blue-400 shrink-0">
            <FileSpreadsheet className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-extrabold text-zinc-100 tracking-tight">Match your data</h1>
              <span className="bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px] font-bold px-2.5 py-0.5 rounded-md">
                File: {fileName}
              </span>
              <span className="bg-blue-950 border border-blue-900 text-blue-300 text-[11px] font-bold px-2.5 py-0.5 rounded-md">
                Total Rows: {allRawRows.length}
              </span>
            </div>
            <p className="text-xs text-zinc-400 font-medium mt-0.5">
              Review detected columns, match fields, and configure lead import options
            </p>
          </div>
        </div>

        {/* Header Action Buttons */}
        <div className="flex items-center gap-3">
          <button
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-xl border border-zinc-700 bg-zinc-950 hover:bg-zinc-900 px-5 py-2.5 text-xs font-bold text-zinc-300 transition-all cursor-pointer"
          >
            Cancel
          </button>
          <button
            id="execute-modal-import-btn"
            onClick={handleExecuteImport}
            disabled={isSubmitting}
            className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-6 py-2.5 text-xs font-extrabold shadow-md shadow-blue-500/20 active:scale-95 transition-all cursor-pointer flex items-center gap-2"
          >
            {isSubmitting ? (
              <span>Saving...</span>
            ) : (
              <>
                <Save className="h-4 w-4 stroke-[2.5]" />
                <span>Save & Import Leads</span>
              </>
            )}
          </button>
          <button
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-zinc-300 hover:bg-zinc-900 rounded-xl transition-colors cursor-pointer ml-1"
            title="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Scrollable Main Content Canvas */}
      <div className="flex-1 overflow-y-auto p-8 max-w-7xl mx-auto w-full space-y-6 bg-zinc-950">
        {/* Table Matching Matrix */}
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl overflow-hidden shadow-sm">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-900 text-zinc-400 font-extrabold uppercase tracking-wider border-b border-zinc-800">
              <tr>
                <th className="py-4 px-6 w-1/5">COLUMN</th>
                <th className="py-4 px-6 w-1/4">MATCHED FIELD</th>
                <th className="py-4 px-6 w-1/5">SAMPLE1</th>
                <th className="py-4 px-6 w-1/5">SAMPLE2</th>
                <th className="py-4 px-6 w-1/5">SAMPLE3</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800 bg-zinc-950 font-medium text-zinc-300">
              {headers.map((header) => {
                const val1 = sample1[header] !== undefined ? String(sample1[header]) : '';
                const val2 = sample2[header] !== undefined ? String(sample2[header]) : '';
                const val3 = sample3[header] !== undefined ? String(sample3[header]) : '';
                const currentMappedVal = columnMappings[header] || 'do_not_import';

                // Collect system fields selected in other rows (except do_not_import)
                const usedFieldsInOtherRows = new Set(
                  Object.entries(columnMappings)
                    .filter(([h, val]) => h !== header && val && val !== 'do_not_import')
                    .map(([, val]) => val)
                );

                // Available options: do_not_import + current row's selected value + unselected fields
                const availableFields = SYSTEM_FIELDS.filter(
                  (sf) => sf.value === 'do_not_import' || sf.value === currentMappedVal || !usedFieldsInOtherRows.has(sf.value)
                );

                return (
                  <tr key={header} className="hover:bg-zinc-900/80 transition-colors">
                    <td className="py-4 px-6 font-bold text-zinc-100 truncate max-w-[200px]" title={header}>
                      {header}{currentMappedVal === 'website' && <span className="ml-1 text-rose-400" title="Required field">*</span>}
                    </td>
                    <td className="py-4 px-6">
                      <select
                        value={currentMappedVal}
                        onChange={(e) => handleFieldSelect(header, e.target.value)}
                        className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-semibold text-zinc-200 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 cursor-pointer uppercase shadow-2xs"
                      >
                        {availableFields.map((sf) => (
                          <option key={sf.value} value={sf.value}>
                            {sf.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-4 px-6 text-zinc-400 truncate max-w-[200px]" title={val1}>
                      {val1 || <span className="text-zinc-400 italic">-</span>}
                    </td>
                    <td className="py-4 px-6 text-zinc-400 truncate max-w-[200px]" title={val2}>
                      {val2 || <span className="text-zinc-400 italic">-</span>}
                    </td>
                    <td className="py-4 px-6 text-zinc-400 truncate max-w-[200px]" title={val3}>
                      {val3 || <span className="text-zinc-400 italic">-</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Additional Preferences & Filters */}
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 space-y-5 shadow-sm">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-zinc-400">Import Options & Filters</h3>
          
          {/* Checkboxes */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-zinc-300">
            <label className="flex items-center gap-3 p-3.5 rounded-xl border border-zinc-800 hover:border-zinc-700 bg-zinc-900/50 cursor-pointer font-semibold select-none transition-colors">
              <input
                type="checkbox"
                checked={ignoreFirstRow}
                onChange={(e) => setIgnoreFirstRow(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-700 text-blue-400 focus:ring-blue-500 cursor-pointer shrink-0"
              />
              <span>Skip First Data Row (only if the first row repeats the header — the header itself is already handled)</span>
            </label>

            <label className="flex items-center gap-3 p-3.5 rounded-xl border border-zinc-800 hover:border-zinc-700 bg-zinc-900/50 cursor-pointer font-semibold select-none transition-colors">
              <input
                type="checkbox"
                checked={updateExistingCrm}
                onChange={(e) => setUpdateExistingCrm(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-700 text-blue-400 focus:ring-blue-500 cursor-pointer shrink-0"
              />
              <div>
                <span>Insert If Already Exists In Main CRM Database And Update It</span>
                <p className="text-[11px] text-zinc-400 font-normal mt-0.5">Only new emails will be added</p>
              </div>
            </label>
          </div>

          {/* List & Tag Custom Selectors */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-2">
            <div>
              <label className="block text-[11px] font-bold uppercase text-zinc-400 mb-1.5">Add To List</label>
              <input
                type="text"
                value={listName}
                onChange={(e) => {
                  const nextName = e.target.value;
                  setListName(nextName);
                  setListNameError(validateListName(nextName));
                }}
                aria-invalid={Boolean(listNameError)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-xs font-semibold text-zinc-200 focus:outline-none shadow-2xs ${listNameError ? 'border-rose-400 focus:border-rose-500' : 'border-zinc-700 focus:border-blue-600'}`}
                placeholder="e.g. contactreachout-leads.csv"
              />
              {listNameError && <p className="mt-1.5 text-[11px] font-semibold text-rose-400">{listNameError}</p>}
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-zinc-400 mb-1.5">In Folder</label>
              <select
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                className="w-full rounded-xl border border-zinc-700 px-3.5 py-2.5 text-xs font-semibold text-zinc-200 focus:border-blue-600 focus:outline-none shadow-2xs cursor-pointer bg-zinc-950"
              >
                <option value="Default">Default</option>
                <option value="Cold Outreach Q3">Cold Outreach Q3</option>
                <option value="Apollo Export">Apollo Export</option>
                <option value="LinkedIn Scraped">LinkedIn Scraped</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-zinc-400 mb-1.5">Add Tags To All</label>
              <select
                value={selectedTag}
                onChange={(e) => setSelectedTag(e.target.value)}
                className="w-full rounded-xl border border-zinc-700 px-3.5 py-2.5 text-xs font-semibold text-zinc-200 focus:border-blue-600 focus:outline-none shadow-2xs cursor-pointer bg-zinc-950"
              >
                <option value="">Select tag</option>
                <option value="Verified Lead">Verified Lead</option>
                <option value="High Priority">High Priority</option>
                <option value="Hospitality / Medical">Hospitality / Medical</option>
                <option value="SaaS Prospect">SaaS Prospect</option>
              </select>
            </div>
          </div>
        </div>

        {/* Content Bottom Action Bar */}
        <div className="flex items-center justify-end gap-3 pt-4 pb-12">
          <button
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-xl border border-zinc-700 bg-zinc-950 hover:bg-zinc-900 px-8 py-3 text-xs font-bold text-zinc-300 transition-all cursor-pointer shadow-2xs"
          >
            Cancel
          </button>
          <button
            onClick={handleExecuteImport}
            disabled={isSubmitting}
            className="rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-10 py-3 text-xs font-extrabold shadow-lg shadow-blue-500/25 active:scale-95 transition-all cursor-pointer flex items-center gap-2.5"
          >
            {isSubmitting ? (
              <span>Saving & Importing Leads...</span>
            ) : (
              <>
                <Save className="h-4 w-4 stroke-[2.5]" />
                <span>Save & Import Leads</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
