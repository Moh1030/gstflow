import React from 'react';
import { useTranslation } from 'react-i18next';

export function TopBar({
  breadcrumb,
  periods,
  selectedPeriod,
  onChangePeriod,
  onOpenMobileMenu,
  theme = 'light',
  onToggleTheme,
  onOpenCommandPalette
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
          Menu
        </button>

        <nav className="breadcrumb" aria-label="Breadcrumb">
          <span>GSTFlow</span>
          {breadcrumb.map((part, idx) => (
            <React.Fragment key={part}>
              <span className="breadcrumb-sep" aria-hidden="true">/</span>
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
        {onOpenCommandPalette && (
          <button
            type="button"
            className="topbar-utility-btn"
            onClick={onOpenCommandPalette}
            aria-label={t('topBar.commandPalette')}
            title="Ctrl+K"
          >
            <span>{t('topBar.commandPalette')}</span>
            <span className="kbd-hint">Ctrl+K</span>
          </button>
        )}

        {onToggleTheme && (
          <button
            type="button"
            className="topbar-utility-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? t('topBar.switchToLight') : t('topBar.switchToDark')}
          >
            {theme === 'dark' ? t('topBar.themeLight') : t('topBar.themeDark')}
          </button>
        )}

        <button
          type="button"
          className="topbar-utility-btn"
          aria-label={t('topBar.language')}
          onClick={() => i18n.changeLanguage(currentLang === 'hi' ? 'en' : 'hi')}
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
