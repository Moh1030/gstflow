/**
 * Placeholder interface for future WhatsApp notifications.
 * Intentionally NOT integrated with any WhatsApp Business API provider yet.
 */
export function createWhatsAppPlaceholderAdapter() {
  return {
    provider: 'whatsapp_placeholder',
    isIntegrated: false,
    async sendReportReady() {
      return {
        ok: false,
        implemented: false,
        status: 'NOT_INTEGRATED',
        message: 'WhatsApp notifications are a placeholder interface only and are not integrated yet.'
      };
    }
  };
}
