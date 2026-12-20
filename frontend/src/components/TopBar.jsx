import React from 'react';
import { ChevronRight, Menu } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function TopBar({
  breadcrumb,
  periods,
  selectedPeriod,
  onChangePeriod,
  onOpenMobileMenu
}) {
  const { t, i18n } = useTranslation();
  const currentLang = i18n.language === 'hi' ? 'hi' : 'en';
  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
        >
          <Menu size={16} />
        </button>

        <nav className="breadcrumb" aria-label="Breadcrumb">
          <span>GSTFlow</span>
          {breadcrumb.map((part, idx) => (
            <React.Fragment key={part}>
              <ChevronRight size={13} aria-hidden="true" />
              {idx === breadcrumb.length - 1 ? (
                <span className="breadcrumb-current">{part}</span>
              ) : (
                <span>{part}</span>
              )}
            </React.Fragment>
          ))}
        </nav>
      </div>

      <div className="period-wrap">
        <button
          type="button"
          className="select-input"
          aria-label={t('topBar.language')}
          onClick={() => i18n.changeLanguage(currentLang === 'hi' ? 'en' : 'hi')}
          style={{ marginRight: 6, cursor: 'pointer' }}
        >
          {currentLang === 'hi' ? 'EN' : 'हिं'}
        </button>

        <label htmlFor="period-select">{t('topBar.period')}</label>
        <select
          id="period-select"
          className="select-input tabular"
          value={selectedPeriod}
          onChange={(e) => onChangePeriod(e.target.value)}
        >
          <option value="ALL">{t('topBar.all')}</option>
          {periods.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </div>
    </header>
  );
}
