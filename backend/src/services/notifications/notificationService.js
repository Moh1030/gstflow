import { recordAuditEvent } from '../audit/auditService.js';

/**
 * Sends non-PII aggregate "report ready" email notifications to opted-in members
 * via the injected provider-agnostic mailer.
 */
export async function sendReportReadyNotifications(
  store,
  ctx,
  { businessId, run, mailer, whatsappAdapter, actorRole = 'owner' }
) {
  const bundle = await store.getBusinessBundle(ctx, businessId);
  if (!bundle) {
    const err = new Error('Business not found.');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }

  const activeMembers = (bundle.members || []).filter((m) => m.status === 'active' && m.user_id);
  const deliveries = [];
  const counts = run.counts_json || {};

  for (const member of activeMembers) {
    const prefs = await store.getNotificationPrefsForUser(ctx, businessId, member.user_id);
    const wantsEmail = prefs ? prefs.email_on_report_ready !== false : true;
    const wantsWhatsapp = Boolean(prefs?.whatsapp_enabled);

    if (wantsEmail && member.invited_email) {
      const subject = `GSTFlow: Report ready for ${run.period} (${counts.reportable ?? 0} reportable rows)`;
      const text = [
        `Your GST preparation run for period ${run.period} is ready for review.`,
        `Rows: ${counts.totalRows ?? 0} total | ${counts.reportable ?? 0} reportable | ${counts.warning ?? 0} warnings | ${counts.error ?? 0} errors.`,
        `Approval status: ${run.approval_status}.`,
        'Notice: Data preparation tool only. Verify all figures with your CA before filing on the GST portal.'
      ].join('\n');

      const res = await mailer.send({
        to: member.invited_email,
        subject,
        text,
        metadata: {
          type: 'report_ready',
          businessId,
          runId: run.id,
          period: run.period
        }
      });
      deliveries.push({
        channel: 'email',
        status: res.ok ? 'sent' : 'failed',
        messageId: res.messageId
      });
    }

    if (wantsWhatsapp && whatsappAdapter) {
      const waRes = await whatsappAdapter.sendReportReady({
        businessId,
        runId: run.id,
        period: run.period
      });
      deliveries.push({
        channel: 'whatsapp_placeholder',
        status: waRes.status,
        implemented: false
      });
    }
  }

  await recordAuditEvent(store, ctx, {
    businessId,
    actorRole,
    action: 'notification.report_ready_dispatched',
    entityType: 'processing_run',
    entityId: run.id,
    metadata: {
      period: run.period,
      emailCount: deliveries.filter((d) => d.channel === 'email').length,
      whatsappPlaceholderCount: deliveries.filter((d) => d.channel === 'whatsapp_placeholder').length
    }
  });

  return { deliveries };
}
