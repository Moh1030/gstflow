import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import gstGlossary from './gstGlossary.json';

/**
 * Resolves a glossary term without ever exposing unreviewed machine translations.
 * Returns `hiReviewed` ONLY when `reviewed === true`; otherwise keeps the English term.
 */
export function resolveGlossaryTerm(termEntry, locale = 'en') {
  if (!termEntry) return '';
  if (locale === 'hi' && termEntry.reviewed === true && termEntry.hiReviewed) {
    return termEntry.hiReviewed;
  }
  return termEntry.en;
}

export function buildGlossaryTranslations(locale = 'en') {
  const out = {};
  for (const term of gstGlossary.terms || []) {
    out[term.key] = resolveGlossaryTerm(term, locale);
  }
  return out;
}

export const i18nResources = {
  en: {
    translation: {
      brandSub: 'GST review ledger',
      noticeBar: 'Prepared data, not a GST return. Verify with your CA before filing.',
      railFooter: 'Local preparation workspace. No GSTN credentials stored.',
      nav: {
        dashboard: 'Dashboard',
        upload: 'Upload',
        review: 'Review',
        all: 'All',
        valid: 'Valid',
        warnings: 'Warnings',
        errors: 'Errors',
        excluded: 'Excluded',
        history: 'History',
        insights: 'Compare & checks',
        export: 'Export',
        settingsGroup: 'Settings',
        rules: 'Rules',
        business: 'Business',
        verificationGroup: 'Verification',
        verifyFile: 'Verify export'
      },
      topBar: {
        period: 'Period',
        all: 'All',
        language: 'Language',
        commandPalette: 'Jump',
        themeLight: 'Light',
        themeDark: 'Dark',
        switchToLight: 'Switch to light theme',
        switchToDark: 'Switch to dark theme'
      },
      commandPalette: {
        placeholder: 'Jump to view or run action…',
        empty: 'No matching views or actions.',
        close: 'Esc'
      },
      actions: {
        uploadReport: 'Upload report',
        loadSample: 'Load sample report',
        processReport: 'Process report',
        downloadExcel: 'Download Excel',
        downloadCaPack: 'Download CA pack',
        markReviewed: 'Mark as reviewed',
        saveFilter: 'Save filter',
        applyFilter: 'Apply',
        deleteFilter: 'Delete'
      },
      review: {
        shortcutsHint: 'Shortcuts: / search, j/k or arrows move row, Enter opens drawer, e toggles edit, Esc closes',
        savedFilters: 'Saved filters',
        saveFilterPlaceholder: 'Filter name…',
        mobileReadOnlyTitle: 'Mobile read-only summary'
      },
      glossary: buildGlossaryTranslations('en')
    }
  },
  hi: {
    translation: {
      brandSub: 'जीएसटी समीक्षा खाता',
      noticeBar: 'यह तैयारी डेटा है, अंतिम GST रिटर्न नहीं। फाइल करने से पहले अपने CA से सत्यापित कराएँ।',
      railFooter: 'स्थानीय कार्यक्षेत्र। कोई GSTN पासवर्ड संग्रहीत नहीं।',
      nav: {
        dashboard: 'डैशबोर्ड',
        upload: 'अपलोड',
        review: 'समीक्षा',
        all: 'सभी',
        valid: 'मान्य',
        warnings: 'चेतावनियाँ',
        errors: 'त्रुटियाँ',
        excluded: 'अलग किए गए',
        history: 'इतिहास',
        insights: 'तुलना व जाँच',
        export: 'निर्यात',
        settingsGroup: 'सेटिंग्स',
        rules: 'नियम',
        business: 'व्यवसाय',
        verificationGroup: 'सत्यापन',
        verifyFile: 'फ़ाइल सत्यापन'
      },
      topBar: {
        period: 'अवधि',
        all: 'सभी',
        language: 'भाषा',
        commandPalette: 'जाएँ',
        themeLight: 'हल्का',
        themeDark: 'गहरा',
        switchToLight: 'हल्का थीम चुनें',
        switchToDark: 'गहरा थीम चुनें'
      },
      commandPalette: {
        placeholder: 'पृष्ठ या कार्य खोजें…',
        empty: 'कोई मेल खाने वाला विकल्प नहीं मिला।',
        close: 'Esc'
      },
      actions: {
        uploadReport: 'रिपोर्ट अपलोड करें',
        loadSample: 'नमूना रिपोर्ट लोड करें',
        processReport: 'रिपोर्ट प्रोसेस करें',
        downloadExcel: 'एक्सेल डाउनलोड करें',
        downloadCaPack: 'CA पैक डाउनलोड करें',
        markReviewed: 'समीक्षित चिह्नित करें',
        saveFilter: 'फ़िल्टर सहेजें',
        applyFilter: 'लागू करें',
        deleteFilter: 'हटाएँ'
      },
      review: {
        shortcutsHint: 'शॉर्टकट: / खोजें, j/k या तीर पंक्ति बदलें, Enter विवरण खोलें, e संपादन, Esc बंद करें',
        savedFilters: 'सहेजे गए फ़िल्टर',
        saveFilterPlaceholder: 'फ़िल्टर नाम…',
        mobileReadOnlyTitle: 'मोबाइल केवल-पठन सारांश'
      },
      glossary: buildGlossaryTranslations('hi')
    }
  }
};

if (!i18n.isInitialized) {
  i18n.use(initReactI18next).init({
    resources: i18nResources,
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false }
  });
}

export { gstGlossary };
export default i18n;
