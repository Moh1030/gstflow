import React from 'react';
import { Upload, Table2, History, Activity, FileSpreadsheet, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function Sidebar({
  activeRoute,
  onNavigate,
  counts,
  mobileOpen,
  onCloseMobile
}) {
  const { t } = useTranslation();
  const handleNav = (route) => {
    onNavigate(route);
    if (onCloseMobile) onCloseMobile();
  };

  const reviewSubItems = [
    { id: 'review:all', label: t('nav.all'), count: counts?.all },
    { id: 'review:valid', label: t('nav.valid'), count: counts?.valid },
    { id: 'review:warnings', label: t('nav.warnings'), count: counts?.warnings },
    { id: 'review:errors', label: t('nav.errors'), count: counts?.errors },
    { id: 'review:excluded', label: t('nav.excluded'), count: counts?.excluded }
  ];

  const reviewSummaryCount = counts
    ? `${counts.reportable} / ${counts.excluded}`
    : undefined;

  return (
    <>
      {mobileOpen && (
        <div
          className="rail-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        className={`left-rail ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="Primary navigation"
      >
        <div className="rail-brand">
          <div className="rail-brand-title">GSTFlow</div>
          <div className="rail-brand-sub">{t('brandSub')}</div>
        </div>

        <nav className="rail-nav">
          <button
            type="button"
            className={`rail-item ${activeRoute === 'upload' ? 'active' : ''}`}
            onClick={() => handleNav('upload')}
          >
            <span className="rail-item-left">
              <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('nav.upload')}</span>
            </span>
          </button>

          <button
            type="button"
            className={`rail-item ${activeRoute === 'review:all' ? 'active' : ''}`}
            onClick={() => handleNav('review:all')}
          >
            <span className="rail-item-left">
              <Table2 size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('nav.review')}</span>
            </span>
            {reviewSummaryCount !== undefined && (
              <span className="rail-count">{reviewSummaryCount}</span>
            )}
          </button>

          {reviewSubItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-subitem ${activeRoute === item.id ? 'active' : ''}`}
              onClick={() => handleNav(item.id)}
            >
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className="rail-count">{item.count}</span>
              )}
            </button>
          ))}

          <button
            type="button"
            className={`rail-item ${activeRoute === 'history' ? 'active' : ''}`}
            onClick={() => handleNav('history')}
          >
            <span className="rail-item-left">
              <History size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('nav.history')}</span>
            </span>
          </button>

          <button
            type="button"
            className={`rail-item ${activeRoute === 'insights' ? 'active' : ''}`}
            onClick={() => handleNav('insights')}
          >
            <span className="rail-item-left">
              <Activity size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('nav.insights')}</span>
            </span>
          </button>

          <button
            type="button"
            className={`rail-item ${activeRoute === 'export' ? 'active' : ''}`}
            onClick={() => handleNav('export')}
          >
            <span className="rail-item-left">
              <FileSpreadsheet size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('nav.export')}</span>
            </span>
          </button>

          <div className="rail-group-label">{t('nav.settingsGroup')}</div>
          <button
            type="button"
            className={`rail-item ${activeRoute === 'settings:rules' ? 'active' : ''}`}
            onClick={() => handleNav('settings:rules')}
          >
            <span className="rail-item-left">
              <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('nav.rules')}</span>
            </span>
          </button>
          <button
            type="button"
            className={`rail-subitem ${activeRoute === 'settings:business' ? 'active' : ''}`}
            onClick={() => handleNav('settings:business')}
          >
            <span>{t('nav.business')}</span>
          </button>
        </nav>

        <div className="rail-footer">
          {t('railFooter')}
        </div>
      </aside>
    </>
  );
}
