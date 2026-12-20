import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sidebar } from './components/Sidebar.jsx';
import { TopBar } from './components/TopBar.jsx';
import { CommandPalette } from './components/CommandPalette.jsx';
import { DashboardView } from './views/DashboardView.jsx';
import { UploadView } from './views/UploadView.jsx';
import { ReviewView } from './views/ReviewView.jsx';
import { HistoryView } from './views/HistoryView.jsx';
import { InsightsView } from './views/InsightsView.jsx';
import { ExportView } from './views/ExportView.jsx';
import { SettingsView } from './views/SettingsView.jsx';
import { ShareView } from './views/ShareView.jsx';
import { VerifyFileView } from './views/VerifyFileView.jsx';
import { isTxReportable } from './utils/formatters.js';

const BREADCRUMBS = {
  dashboard: ['Dashboard'],
  upload: ['Upload'],
  'review:all': ['Review', 'All'],
  'review:valid': ['Review', 'Valid'],
  'review:warnings': ['Review', 'Warnings'],
  'review:errors': ['Review', 'Errors'],
  'review:excluded': ['Review', 'Excluded'],
  history: ['History'],
  insights: ['Compare & checks'],
  export: ['Export'],
  'settings:rules': ['Settings', 'Rules'],
  'settings:business': ['Settings', 'Business'],
  verify: ['Verify export']
};

function getInitialTheme() {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('gstflow_theme');
    if (saved === 'light' || saved === 'dark') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // ignore storage errors
  }
  return 'light';
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    try {
      window.localStorage.setItem('gstflow_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  const path = typeof window !== 'undefined' ? window.location.pathname : '';
  const sharePathMatch = path.match(/^\/share\/([^/]+)\/?$/);
  if (sharePathMatch) {
    return (
      <ShareView
        token={decodeURIComponent(sharePathMatch[1])}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }
  if (/^\/verify\/?$/.test(path)) {
    return <VerifyFileView theme={theme} onToggleTheme={toggleTheme} />;
  }
  return <WorkspaceApp theme={theme} onToggleTheme={toggleTheme} />;
}

function WorkspaceApp({ theme, onToggleTheme }) {
  const { t, i18n } = useTranslation();
  const [activeRoute, setActiveRoute] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [selectedFile, setSelectedFile] = useState(null);
  const [isSampleSource, setIsSampleSource] = useState(false);
  const [columnCheck, setColumnCheck] = useState(null);
  const [uploadError, setUploadError] = useState(null);
  const [processedData, setProcessedData] = useState(null);
  const [selectedPeriod, setSelectedPeriod] = useState('ALL');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [lastRevalidation, setLastRevalidation] = useState(null);
  const [editError, setEditError] = useState(null);
  const [approvalStatus, setApprovalStatus] = useState('pending_review');
  const [lastExportMeta, setLastExportMeta] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [selectedTemplateKeyVersion, setSelectedTemplateKeyVersion] = useState('AMAZON_IN_MTR:1');
  const [selectedCsvText, setSelectedCsvText] = useState('');
  const [featureFlags, setFeatureFlags] = useState({ accountingExport: false });
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/rules')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.ok) {
          if (data.featureFlags) {
            setFeatureFlags(data.featureFlags);
          }
          if (Array.isArray(data.reportMappings)) {
            setTemplates(data.reportMappings);
            if (data.reportMappings[0]) {
              setSelectedTemplateKeyVersion(
                `${data.reportMappings[0].templateKey}:${data.reportMappings[0].version}`
              );
            }
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeTemplateObj = useMemo(
    () =>
      templates.find((t) => `${t.templateKey}:${t.version}` === selectedTemplateKeyVersion) ||
      templates[0] ||
      null,
    [templates, selectedTemplateKeyVersion]
  );

  const runColumnCheckForFile = async (file, templateObj) => {
    setBusy(true);
    setUploadError(null);
    setProcessedData(null);
    setSelectedFile(file);
    setIsSampleSource(false);

    try {
      const text = await file.text();
      setSelectedCsvText(text);
      const form = new FormData();
      form.append('file', file);
      if (templateObj) {
        form.append('mappingTemplate', JSON.stringify(templateObj));
      }
      form.append('strictUnknownColumns', 'true');
      const res = await fetch('/api/check-columns', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setColumnCheck(null);
        setUploadError(data.error || { code: 'CHECK_FAILED', message: 'Column check failed.' });
      } else {
        setColumnCheck(data);
      }
    } catch {
      setUploadError({
        code: 'NETWORK_ERROR',
        message: 'Could not reach the backend API server.'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSelectFile = async (file) => runColumnCheckForFile(file, activeTemplateObj);

  const handleSelectTemplate = (keyVer) => {
    setSelectedTemplateKeyVersion(keyVer);
    const tpl = templates.find((t) => `${t.templateKey}:${t.version}` === keyVer) || null;
    if (selectedFile && !isSampleSource) {
      runColumnCheckForFile(selectedFile, tpl);
    }
  };

  const handleSaveTemplateAndRecheck = async (newConfig) => {
    const sameKeyVersions = templates.filter((t) => t.templateKey === newConfig.templateKey);
    const maxVersion = sameKeyVersions.reduce((m, t) => Math.max(m, Number(t.version || 1)), 0);
    const nextVersion = maxVersion + 1;
    const versionedTemplate = {
      ...newConfig,
      id: newConfig.templateKey,
      version: nextVersion
    };
    const keyVer = `${versionedTemplate.templateKey}:${nextVersion}`;
    setTemplates((prev) => [versionedTemplate, ...prev]);
    setSelectedTemplateKeyVersion(keyVer);
    setToast(`Created template version ${versionedTemplate.templateKey} v${nextVersion}.`);
    if (selectedFile) {
      await runColumnCheckForFile(selectedFile, versionedTemplate);
    }
  };

  const handleCheckSample = async () => {
    setBusy(true);
    setUploadError(null);
    setProcessedData(null);
    setSelectedFile(null);
    setIsSampleSource(true);

    try {
      const res = await fetch('/api/check-columns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useSample: true })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setColumnCheck(null);
        setUploadError(data.error || { code: 'SAMPLE_ERROR', message: 'Could not load sample.' });
      } else {
        setColumnCheck(data);
      }
    } catch {
      setUploadError({
        code: 'NETWORK_ERROR',
        message: 'Could not reach the backend API server.'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleProcessCurrent = async () => {
    if (!columnCheck?.ok) return;
    setBusy(true);
    setUploadError(null);

    try {
      let res;
      if (isSampleSource) {
        res = await fetch('/api/process', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ useSample: true })
        });
      } else if (selectedFile) {
        const form = new FormData();
        form.append('file', selectedFile);
        if (activeTemplateObj) {
          form.append('mappingTemplate', JSON.stringify(activeTemplateObj));
        }
        res = await fetch('/api/process', { method: 'POST', body: form });
      }

      const data = await res.json();
      if (!res.ok || !data.ok) {
        setUploadError(data.error || { code: 'PROCESS_ERROR', message: 'Processing failed.' });
      } else {
        setProcessedData(data);
        setSelectedPeriod('ALL');
        const hasWarnings = (data.batch?.summaries?.statusCounts?.WARNING || 0) > 0;
        setApprovalStatus(hasWarnings ? 'pending_review' : 'reviewed');
        setLastExportMeta(null);
        setToast(`Processed ${data.batch.summaries.totalRows} rows.`);
      }
    } catch {
      setUploadError({
        code: 'NETWORK_ERROR',
        message: 'Could not process report on the backend API.'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevalidateRow = async ({ rowIndex, action, fieldName, afterValue, reason }) => {
    if (!processedData?.batch?.transactions) return;
    setRevalidating(true);
    setEditError(null);
    try {
      const res = await fetch('/api/revalidate-row', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transactions: processedData.batch.transactions,
          rowIndex,
          action,
          fieldName,
          afterValue,
          reason
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setEditError(data.error?.message || 'Could not re-validate row.');
      } else {
        setProcessedData((prev) => ({
          ...prev,
          batch: data.batch
        }));
        setApprovalStatus((prev) => (prev === 'reviewed' ? 'reopened' : 'pending_review'));
        setLastExportMeta(null);
        setLastRevalidation({
          rowIndex,
          before: data.before,
          after: data.after
        });
        setToast(
          action === 'revert'
            ? `Row ${rowIndex} reverted to source values.`
            : `Row ${rowIndex} updated and re-validated.`
        );
      }
    } catch {
      setEditError('Could not reach backend /api/revalidate-row.');
    } finally {
      setRevalidating(false);
    }
  };

  const handleMarkReviewed = () => {
    setApprovalStatus('reviewed');
    setToast('Run marked as reviewed. Export is unlocked.');
  };

  const handleDownloadExcel = async () => {
    if (!processedData?.batch) return;
    setExporting(true);
    try {
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batch: processedData.batch,
          meta: processedData.meta,
          period: selectedPeriod
        })
      });
      if (!res.ok) {
        throw new Error('Export failed');
      }
      const checksum = res.headers.get('X-Export-Checksum') || '—';
      const engineVersion = res.headers.get('X-Engine-Version') || '1.0.0';
      const rulesVersion = res.headers.get('X-Rules-Version') || '2026.04.1';
      const firstGstin =
        processedData.batch.transactions?.find((t) => t.sellerGstin)?.sellerGstin || '—';
      setLastExportMeta({
        businessName: 'Stateless Session',
        gstin: firstGstin,
        period: selectedPeriod,
        runId: 'stateless-session',
        engineVersion,
        rulesVersion,
        exportedAt: new Date().toISOString(),
        exportedBy: 'Stateless User',
        checksum
      });

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const periodTag = selectedPeriod === 'ALL' ? 'all-periods' : selectedPeriod;
      a.download = `gstflow-preparation-${periodTag}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setToast('Excel preparation workbook downloaded.');
    } catch {
      setToast('Could not generate Excel workbook.');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadCaPack = async () => {
    if (!processedData?.batch) return;
    setExporting(true);
    try {
      const res = await fetch('/api/ca-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batch: processedData.batch,
          meta: processedData.meta,
          period: selectedPeriod
        })
      });
      if (!res.ok) {
        throw new Error('CA Pack failed');
      }
      const checksum = res.headers.get('X-Export-Checksum') || '—';
      const engineVersion = res.headers.get('X-Engine-Version') || '1.0.0';
      const rulesVersion = res.headers.get('X-Rules-Version') || '2026.04.1';
      const firstGstin =
        processedData.batch.transactions?.find((t) => t.sellerGstin)?.sellerGstin || '—';
      setLastExportMeta({
        businessName: 'Stateless Session',
        gstin: firstGstin,
        period: selectedPeriod,
        runId: 'stateless-session',
        engineVersion,
        rulesVersion,
        exportedAt: new Date().toISOString(),
        exportedBy: 'Stateless User',
        checksum
      });

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const periodTag = selectedPeriod === 'ALL' ? 'all-periods' : selectedPeriod;
      a.download = `gstflow-ca-pack-${periodTag}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setToast('CA review pack (.zip) downloaded.');
    } catch {
      setToast('Could not generate CA pack.');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadAccountingExport = async ({ format, ledgerConfig }) => {
    if (!processedData?.batch) return;
    setExporting(true);
    try {
      const res = await fetch('/api/accounting-export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batch: processedData.batch,
          meta: processedData.meta,
          period: selectedPeriod,
          format,
          ledgerConfig
        })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error?.message || 'Accounting export disabled or failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const periodTag = selectedPeriod === 'ALL' ? 'all-periods' : selectedPeriod;
      const ext = format === 'tally_xml' ? 'xml' : format === 'zoho_csv' ? 'zip' : 'xlsx';
      a.download = `gstflow-${format}-${periodTag}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setToast(`Accounting export (${format}) downloaded.`);
    } catch (err) {
      setToast(err.message || 'Could not generate accounting export.');
    } finally {
      setExporting(false);
    }
  };

  const reviewCounts = useMemo(() => {
    const txs = processedData?.batch?.transactions || [];
    if (!txs.length) return null;
    const scoped =
      selectedPeriod === 'ALL'
        ? txs
        : txs.filter((t) => t.invoiceDate && t.invoiceDate.startsWith(selectedPeriod));
    const reportable = scoped.filter(isTxReportable).length;
    return {
      all: scoped.length,
      valid: scoped.filter((t) => t.validation?.status === 'VALID').length,
      warnings: scoped.filter((t) => t.validation?.status === 'WARNING').length,
      errors: scoped.filter((t) => t.validation?.status === 'ERROR').length,
      excluded: scoped.length - reportable,
      reportable
    };
  }, [processedData, selectedPeriod]);

  const uploadStepIndex = processedData
    ? 3
    : columnCheck?.ok
      ? 1
      : 0;

  const handleLoadAndProcessSample = async () => {
    setBusy(true);
    setUploadError(null);
    setSelectedFile(null);
    setIsSampleSource(true);
    try {
      const checkRes = await fetch('/api/check-columns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useSample: true })
      });
      const checkJson = await checkRes.json();
      if (!checkRes.ok || !checkJson.ok) {
        setUploadError(checkJson.error || { code: 'SAMPLE_ERROR', message: 'Could not load sample.' });
        return;
      }
      setColumnCheck(checkJson);

      const procRes = await fetch('/api/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useSample: true })
      });
      const procJson = await procRes.json();
      if (!procRes.ok || !procJson.ok) {
        setUploadError(procJson.error || { code: 'PROCESS_ERROR', message: 'Processing failed.' });
      } else {
        setProcessedData(procJson);
        setSelectedPeriod('ALL');
        const hasWarnings = (procJson.batch?.summaries?.statusCounts?.WARNING || 0) > 0;
        setApprovalStatus(hasWarnings ? 'pending_review' : 'reviewed');
        setLastExportMeta(null);
        setToast(`Loaded and processed ${procJson.batch.summaries.totalRows} SAMPLE rows.`);
      }
    } catch {
      setUploadError({ code: 'NETWORK_ERROR', message: 'Could not reach the backend API server.' });
    } finally {
      setBusy(false);
    }
  };

  const renderView = () => {
    if (activeRoute === 'dashboard') {
      return (
        <DashboardView
          processedData={processedData}
          approvalStatus={approvalStatus}
          lastExportMeta={lastExportMeta}
          selectedPeriod={selectedPeriod}
          onSelectPeriod={setSelectedPeriod}
          onNavigate={setActiveRoute}
          onLoadSample={handleLoadAndProcessSample}
          busy={busy}
        />
      );
    }

    if (activeRoute === 'upload') {
      return (
        <UploadView
          stepIndex={uploadStepIndex}
          columnCheck={columnCheck}
          uploadError={uploadError}
          busy={busy}
          processedData={processedData}
          templates={templates}
          selectedTemplateKeyVersion={selectedTemplateKeyVersion}
          selectedCsvText={selectedCsvText}
          onSelectTemplate={handleSelectTemplate}
          onSaveTemplateAndRecheck={handleSaveTemplateAndRecheck}
          onSelectFile={handleSelectFile}
          onCheckSample={handleCheckSample}
          onProcessCurrent={handleProcessCurrent}
          onNavigate={setActiveRoute}
        />
      );
    }

    if (activeRoute.startsWith('review:')) {
      const mode = activeRoute.split(':')[1];
      return (
        <ReviewView
          filterMode={mode}
          processedData={processedData}
          selectedPeriod={selectedPeriod}
          onNavigate={setActiveRoute}
          onDownloadExcel={handleDownloadExcel}
          exporting={exporting}
          onClearToast={() => setToast(null)}
          onRevalidateRow={handleRevalidateRow}
          revalidating={revalidating}
          lastRevalidation={lastRevalidation}
          editError={editError}
        />
      );
    }

    if (activeRoute === 'history') {
      return (
        <HistoryView
          businessId={null}
          authToken={null}
          onOpenHistoricalRun={() => {}}
          onNavigate={setActiveRoute}
        />
      );
    }

    if (activeRoute === 'insights') {
      return <InsightsView processedData={processedData} onNavigate={setActiveRoute} />;
    }

    if (activeRoute === 'export') {
      return (
        <ExportView
          processedData={processedData}
          exporting={exporting}
          approvalStatus={approvalStatus}
          lastExportMeta={lastExportMeta}
          selectedPeriod={selectedPeriod}
          featureFlags={featureFlags}
          onMarkReviewed={handleMarkReviewed}
          onDownloadExcel={handleDownloadExcel}
          onDownloadCaPack={handleDownloadCaPack}
          onDownloadAccountingExport={handleDownloadAccountingExport}
          onNavigate={setActiveRoute}
        />
      );
    }

    if (activeRoute.startsWith('settings:')) {
      const subView = activeRoute.split(':')[1];
      return <SettingsView subView={subView} onNavigate={setActiveRoute} />;
    }

    if (activeRoute === 'verify') {
      return <VerifyFileView embedded theme={theme} onToggleTheme={onToggleTheme} />;
    }

    return null;
  };

  const commands = useMemo(
    () => [
      { id: 'nav:dashboard', label: t('nav.dashboard'), group: 'Navigate', action: () => setActiveRoute('dashboard') },
      { id: 'nav:upload', label: t('nav.upload'), group: 'Navigate', action: () => setActiveRoute('upload') },
      { id: 'nav:review:all', label: `${t('nav.review')}: ${t('nav.all')}`, group: 'Navigate', action: () => setActiveRoute('review:all') },
      { id: 'nav:review:warnings', label: `${t('nav.review')}: ${t('nav.warnings')}`, group: 'Navigate', action: () => setActiveRoute('review:warnings') },
      { id: 'nav:review:errors', label: `${t('nav.review')}: ${t('nav.errors')}`, group: 'Navigate', action: () => setActiveRoute('review:errors') },
      { id: 'nav:review:excluded', label: `${t('nav.review')}: ${t('nav.excluded')}`, group: 'Navigate', action: () => setActiveRoute('review:excluded') },
      { id: 'nav:history', label: t('nav.history'), group: 'Navigate', action: () => setActiveRoute('history') },
      { id: 'nav:insights', label: t('nav.insights'), group: 'Navigate', action: () => setActiveRoute('insights') },
      { id: 'nav:export', label: t('nav.export'), group: 'Navigate', action: () => setActiveRoute('export') },
      { id: 'nav:settings:business', label: `${t('nav.settingsGroup')}: ${t('nav.business')}`, group: 'Settings', action: () => setActiveRoute('settings:business') },
      { id: 'nav:settings:rules', label: `${t('nav.settingsGroup')}: ${t('nav.rules')}`, group: 'Settings', action: () => setActiveRoute('settings:rules') },
      { id: 'nav:verify', label: t('nav.verifyFile'), group: 'Verification', action: () => setActiveRoute('verify') },
      { id: 'act:sample', label: t('actions.loadSample'), group: 'Action', action: handleLoadAndProcessSample },
      {
        id: 'act:theme',
        label: theme === 'dark' ? t('topBar.switchToLight') : t('topBar.switchToDark'),
        group: 'Appearance',
        action: onToggleTheme
      },
      {
        id: 'act:lang',
        label: i18n.language === 'hi' ? 'Switch language to English' : 'भाषा हिन्दी में बदलें',
        group: 'Language',
        action: () => i18n.changeLanguage(i18n.language === 'hi' ? 'en' : 'hi')
      }
    ],
    [t, theme, onToggleTheme, i18n]
  );

  return (
    <div className="app-shell">
      <Sidebar
        activeRoute={activeRoute}
        onNavigate={setActiveRoute}
        counts={reviewCounts}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="workspace-col">
        <TopBar
          breadcrumb={BREADCRUMBS[activeRoute] || ['Dashboard']}
          periods={processedData?.periods || []}
          selectedPeriod={selectedPeriod}
          onChangePeriod={setSelectedPeriod}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          theme={theme}
          onToggleTheme={onToggleTheme}
          onOpenCommandPalette={() => setPaletteOpen(true)}
        />

        <div className="notice-bar" role="note">
          {t('noticeBar')}
        </div>

        <main className="main-area">{renderView()}</main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={commands}
      />

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          <span>{toast}</span>
          <button
            type="button"
            className="toast-close"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
