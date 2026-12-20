import { describe, it, expect } from 'vitest';
import i18n, {
  gstGlossary,
  resolveGlossaryTerm,
  buildGlossaryTranslations
} from '../../i18n/index.js';

describe('Stage 9 bilingual UI & unreviewed GST glossary guard', () => {
  it('translates UI navigation to Hindi while keeping unreviewed GST tax terms in English', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.t('nav.upload')).toBe('Upload');
    expect(i18n.t('actions.downloadExcel')).toBe('Download Excel');

    await i18n.changeLanguage('hi');
    expect(i18n.t('nav.upload')).toBe('अपलोड');
    expect(i18n.t('actions.downloadExcel')).toBe('एक्सेल डाउनलोड करें');

    // No GST term has reviewed=true yet -> must remain exact English verbatim in Hindi UI!
    const hiGlossary = buildGlossaryTranslations('hi');
    for (const term of gstGlossary.terms) {
      expect(term.reviewed).toBe(false);
      expect(hiGlossary[term.key]).toBe(term.en);
    }

    // Once reviewed=true & hiReviewed provided, resolveGlossaryTerm surfaces the verified Hindi phrase
    expect(
      resolveGlossaryTerm(
        { key: 'taxableValue', en: 'Taxable value', hiReviewed: 'कर योग्य मूल्य', reviewed: true },
        'hi'
      )
    ).toBe('कर योग्य मूल्य');
  });
});
