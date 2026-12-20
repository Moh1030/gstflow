import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CHECKLIST_PATH = path.resolve(__dirname, '../../../../docs/ca-review-checklist.md');

/**
 * Parses docs/ca-review-checklist.md into structured rows for the Excel Assumptions sheet.
 */
export function loadCaChecklistAssumptions(checklistPath = DEFAULT_CHECKLIST_PATH) {
  if (!fs.existsSync(checklistPath)) {
    return [
      {
        index: 1,
        title: 'CA Checklist Not Found',
        rule: 'Checklist file missing at export time',
        codeLocation: 'docs/ca-review-checklist.md',
        currentBehaviour: 'Assumptions could not be loaded automatically.',
        questionForCa: 'Review docs/ca-review-checklist.md manually before filing.'
      }
    ];
  }

  const content = fs.readFileSync(checklistPath, 'utf8');
  const sections = content.split(/^##\s+/m).slice(1);
  const items = [];

  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    const headingLine = (lines[0] || '').trim();
    const headingMatch = headingLine.match(/^(\d+)\.\s*(.+)$/);
    const index = headingMatch ? Number(headingMatch[1]) : items.length + 1;
    const title = headingMatch ? headingMatch[2].trim() : headingLine;

    const fields = {
      rule: '',
      codeLocation: '',
      currentBehaviour: '',
      questionForCa: ''
    };

    let activeKey = null;
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^-\s*\*\*Rule:\*\*/i.test(line)) {
        activeKey = 'rule';
        fields.rule = line.replace(/^-\s*\*\*Rule:\*\*\s*/i, '').trim();
      } else if (/^-\s*\*\*Where it lives in code:\*\*/i.test(line)) {
        activeKey = 'codeLocation';
        fields.codeLocation = line.replace(/^-\s*\*\*Where it lives in code:\*\*\s*/i, '').trim();
      } else if (/^-\s*\*\*Current behaviour:\*\*/i.test(line)) {
        activeKey = 'currentBehaviour';
        fields.currentBehaviour = line.replace(/^-\s*\*\*Current behaviour:\*\*\s*/i, '').trim();
      } else if (/^-\s*\*\*Question to ask the CA:\*\*/i.test(line)) {
        activeKey = 'questionForCa';
        fields.questionForCa = line.replace(/^-\s*\*\*Question to ask the CA:\*\*\s*/i, '').trim();
      } else if (activeKey && line.trim() !== '' && !line.startsWith('---')) {
        const cleaned = line.trim().replace(/^[-*]\s+/, '').replace(/`/g, '');
        fields[activeKey] = fields[activeKey]
          ? `${fields[activeKey]} ${cleaned}`
          : cleaned;
      }
    }

    fields.codeLocation = fields.codeLocation.replace(/`/g, '');
    items.push({
      index,
      title,
      ...fields
    });
  }

  return items;
}
