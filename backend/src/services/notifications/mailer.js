/**
 * Provider-agnostic email mailer abstraction.
 * Supports custom transports (SMTP, SES, Resend, Postmark) or falls back cleanly
 * to an in-memory/noop capture transport without external network calls.
 */
export function createMailer({ provider = process.env.MAIL_PROVIDER || 'memory', transport = null } = {}) {
  const sentMessages = [];

  return {
    provider,
    getSentMessages() {
      return [...sentMessages];
    },
    async send({ to, subject, text, html = null, metadata = {} }) {
      const envelope = {
        provider,
        to,
        subject,
        text,
        html,
        metadata,
        sentAt: new Date().toISOString()
      };

      if (transport && typeof transport.send === 'function') {
        const result = await transport.send(envelope);
        sentMessages.push({ ...envelope, transportResult: result });
        return { ok: true, provider, messageId: result?.messageId || null };
      }

      sentMessages.push(envelope);
      return {
        ok: true,
        provider,
        messageId: `mem-${sentMessages.length}`
      };
    }
  };
}
