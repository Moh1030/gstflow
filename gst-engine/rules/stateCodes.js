/**
 * Official Indian GST State and Union Territory Codes.
 * Source: GSTN / CBIC State Code Master.
 *
 * TODO: CA verification — Confirm UTGST vs SGST treatment for Jammu & Kashmir (01),
 * Ladakh (38), and merged DNH & Daman & Diu (26 vs legacy 25) for the relevant return period.
 */

export const GST_STATE_CODES = Object.freeze({
  '01': { code: '01', name: 'Jammu and Kashmir', type: 'UT_WITH_LEGISLATURE', intraTaxType: 'SGST' }, // TODO: CA verification
  '02': { code: '02', name: 'Himachal Pradesh', type: 'STATE', intraTaxType: 'SGST' },
  '03': { code: '03', name: 'Punjab', type: 'STATE', intraTaxType: 'SGST' },
  '04': { code: '04', name: 'Chandigarh', type: 'UT', intraTaxType: 'UTGST' },
  '05': { code: '05', name: 'Uttarakhand', type: 'STATE', intraTaxType: 'SGST' },
  '06': { code: '06', name: 'Haryana', type: 'STATE', intraTaxType: 'SGST' },
  '07': { code: '07', name: 'Delhi', type: 'UT_WITH_LEGISLATURE', intraTaxType: 'SGST' },
  '08': { code: '08', name: 'Rajasthan', type: 'STATE', intraTaxType: 'SGST' },
  '09': { code: '09', name: 'Uttar Pradesh', type: 'STATE', intraTaxType: 'SGST' },
  '10': { code: '10', name: 'Bihar', type: 'STATE', intraTaxType: 'SGST' },
  '11': { code: '11', name: 'Sikkim', type: 'STATE', intraTaxType: 'SGST' },
  '12': { code: '12', name: 'Arunachal Pradesh', type: 'STATE', intraTaxType: 'SGST' },
  '13': { code: '13', name: 'Nagaland', type: 'STATE', intraTaxType: 'SGST' },
  '14': { code: '14', name: 'Manipur', type: 'STATE', intraTaxType: 'SGST' },
  '15': { code: '15', name: 'Mizoram', type: 'STATE', intraTaxType: 'SGST' },
  '16': { code: '16', name: 'Tripura', type: 'STATE', intraTaxType: 'SGST' },
  '17': { code: '17', name: 'Meghalaya', type: 'STATE', intraTaxType: 'SGST' },
  '18': { code: '18', name: 'Assam', type: 'STATE', intraTaxType: 'SGST' },
  '19': { code: '19', name: 'West Bengal', type: 'STATE', intraTaxType: 'SGST' },
  '20': { code: '20', name: 'Jharkhand', type: 'STATE', intraTaxType: 'SGST' },
  '21': { code: '21', name: 'Odisha', type: 'STATE', intraTaxType: 'SGST' },
  '22': { code: '22', name: 'Chhattisgarh', type: 'STATE', intraTaxType: 'SGST' },
  '23': { code: '23', name: 'Madhya Pradesh', type: 'STATE', intraTaxType: 'SGST' },
  '24': { code: '24', name: 'Gujarat', type: 'STATE', intraTaxType: 'SGST' },
  '25': { code: '25', name: 'Daman and Diu', type: 'UT_LEGACY', intraTaxType: 'UTGST' }, // Merged into 26; kept for historical reports
  '26': { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', type: 'UT', intraTaxType: 'UTGST' },
  '27': { code: '27', name: 'Maharashtra', type: 'STATE', intraTaxType: 'SGST' },
  '28': { code: '28', name: 'Andhra Pradesh (Before Division)', type: 'STATE_LEGACY', intraTaxType: 'SGST' },
  '29': { code: '29', name: 'Karnataka', type: 'STATE', intraTaxType: 'SGST' },
  '30': { code: '30', name: 'Goa', type: 'STATE', intraTaxType: 'SGST' },
  '31': { code: '31', name: 'Lakshadweep', type: 'UT', intraTaxType: 'UTGST' },
  '32': { code: '32', name: 'Kerala', type: 'STATE', intraTaxType: 'SGST' },
  '33': { code: '33', name: 'Tamil Nadu', type: 'STATE', intraTaxType: 'SGST' },
  '34': { code: '34', name: 'Puducherry', type: 'UT_WITH_LEGISLATURE', intraTaxType: 'SGST' },
  '35': { code: '35', name: 'Andaman and Nicobar Islands', type: 'UT', intraTaxType: 'UTGST' },
  '36': { code: '36', name: 'Telangana', type: 'STATE', intraTaxType: 'SGST' },
  '37': { code: '37', name: 'Andhra Pradesh', type: 'STATE', intraTaxType: 'SGST' },
  '38': { code: '38', name: 'Ladakh', type: 'UT', intraTaxType: 'UTGST' }, // TODO: CA verification
  '97': { code: '97', name: 'Other Territory', type: 'OTHER_TERRITORY', intraTaxType: 'UTGST' } // TODO: CA verification
});

const STATE_ALIASES = Object.freeze({
  'jammu & kashmir': '01',
  'jammu and kashmir': '01',
  'j&k': '01',
  'himachal pradesh': '02',
  'punjab': '03',
  'chandigarh': '04',
  'uttarakhand': '05',
  'uttaranchal': '05',
  'haryana': '06',
  'delhi': '07',
  'new delhi': '07',
  'nct of delhi': '07',
  'rajasthan': '08',
  'uttar pradesh': '09',
  'bihar': '10',
  'sikkim': '11',
  'arunachal pradesh': '12',
  'nagaland': '13',
  'manipur': '14',
  'mizoram': '15',
  'tripura': '16',
  'meghalaya': '17',
  'assam': '18',
  'west bengal': '19',
  'jharkhand': '20',
  'odisha': '21',
  'orissa': '21',
  'chhattisgarh': '22',
  'chattisgarh': '22',
  'madhya pradesh': '23',
  'gujarat': '24',
  'daman and diu': '25',
  'daman & diu': '25',
  'dadra and nagar haveli': '26',
  'dadra and nagar haveli and daman and diu': '26',
  'dadra & nagar haveli and daman & diu': '26',
  'dnhdd': '26',
  'maharashtra': '27',
  'karnataka': '29',
  'goa': '30',
  'lakshadweep': '31',
  'kerala': '32',
  'tamil nadu': '33',
  'tamilnadu': '33',
  'puducherry': '34',
  'pondicherry': '34',
  'andaman and nicobar islands': '35',
  'andaman & nicobar islands': '35',
  'andaman and nicobar': '35',
  'telangana': '36',
  'andhra pradesh': '37',
  'ladakh': '38',
  'other territory': '97'
});

/**
 * Resolves a raw state input (e.g., "27", "27-Maharashtra", "Maharashtra") to a 2-digit GST state code.
 * Returns null if the input cannot be matched confidently.
 */
export function normalizeStateCode(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  // Case 1: Pure 1 or 2 digit code like "7" or "27"
  if (/^\d{1,2}$/.test(raw)) {
    const padded = raw.padStart(2, '0');
    return GST_STATE_CODES[padded] ? padded : null;
  }

  // Case 2: Prefixed format like "27-Maharashtra" or "27 - MAHARASHTRA"
  const prefixMatch = raw.match(/^(\d{2})\s*[-:]\s*(.+)$/);
  if (prefixMatch) {
    const code = prefixMatch[1];
    if (GST_STATE_CODES[code]) return code;
  }

  // Case 3: Exact or alias name lookup
  const normalizedName = raw.toLowerCase().replace(/\s+/g, ' ');
  if (STATE_ALIASES[normalizedName]) {
    return STATE_ALIASES[normalizedName];
  }

  return null;
}

export function isValidStateCode(code) {
  return Boolean(code && GST_STATE_CODES[String(code)]);
}

export function getStateInfo(code) {
  return GST_STATE_CODES[String(code)] || null;
}
