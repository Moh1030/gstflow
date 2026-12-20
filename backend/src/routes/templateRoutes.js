import express from 'express';
import { validateBody } from '../middleware/validate.js';
import {
  createMappingTemplateSchema,
  previewMappingSchema
} from '../validation/schemas.js';
import {
  CANONICAL_MAPPING_FIELDS,
  buildValidatedTemplateConfig
} from '../services/templates/mappingTemplateService.js';
import { previewMappedRows } from '../services/parser/index.js';
import { recordAuditEvent } from '../services/audit/auditService.js';

function handleRouteError(res, err) {
  const status = err?.status || 500;
  const code = err?.code || 'INTERNAL_ERROR';
  const message =
    status >= 500
      ? 'Unexpected server error while handling mapping template request.'
      : err?.message || 'Request rejected.';
  return res.status(status).json({
    ok: false,
    error: { code, message }
  });
}

export function createTemplateRouter({ store, writeLimiter }) {
  const router = express.Router();

  router.get('/mapping-templates', async (req, res) => {
    const ctx = { user: req.user, accessToken: req.accessToken };
    const businessId = req.query?.businessId ? String(req.query.businessId) : null;
    try {
      const templates = await store.listMappingTemplates(ctx, businessId);
      return res.json({
        ok: true,
        templates,
        canonicalFields: CANONICAL_MAPPING_FIELDS
      });
    } catch (err) {
      return handleRouteError(res, err);
    }
  });

  router.post(
    '/mapping-templates',
    writeLimiter,
    validateBody(createMappingTemplateSchema),
    async (req, res) => {
      const ctx = { user: req.user, accessToken: req.accessToken };
      try {
        const created = await store.createMappingTemplateVersion(ctx, req.body);

        if (created.business_id) {
          await recordAuditEvent(store, ctx, {
            businessId: created.business_id,
            actorRole: 'owner',
            action: 'mapping_template.version_created',
            entityType: 'mapping_template',
            entityId: created.id,
            metadata: {
              templateKey: created.template_key,
              version: created.version,
              marketplace: created.marketplace
            }
          });
        }

        return res.status(201).json({ ok: true, template: created });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/mapping-templates/preview',
    validateBody(previewMappingSchema),
    async (req, res) => {
      try {
        const { csvText, templateConfig } = req.body;
        const normalizedConfig = buildValidatedTemplateConfig(templateConfig, 1);
        const preview = previewMappedRows(csvText, normalizedConfig, 5);
        if (!preview.ok) {
          return res.status(400).json({
            ok: false,
            error: preview.error
          });
        }
        return res.json({
          ok: true,
          meta: preview.meta,
          previewTransactions: preview.previewTransactions
        });
      } catch (err) {
        return handleRouteError(res, err);
      }
    }
  );

  return router;
}
