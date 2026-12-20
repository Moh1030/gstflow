/**
 * Declarative marketplace CSV mapping configurations.
 *
 * New marketplaces (e.g., Flipkart, Meesho, Shopify) can be added by appending
 * a new report definition to REPORT_MAPPINGS without changing parser logic.
 */

export const SUPPORTED_FILE_EXTENSIONS = Object.freeze(['.csv']);
export const SUPPORTED_MIME_TYPES = Object.freeze([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel'
]);

export const CANONICAL_MAPPING_FIELDS = Object.freeze([
  { key: 'sellerGstin', label: 'Seller GSTIN', type: 'gstin', required: true, group: 'fieldMap' },
  { key: 'invoiceNumber', label: 'Invoice Number', type: 'string', required: true, group: 'fieldMap' },
  { key: 'invoiceDate', label: 'Invoice Date', type: 'date', required: true, group: 'fieldMap' },
  { key: 'transactionType', label: 'Transaction Type (Shipment / Refund / Cancel)', type: 'string', required: true, group: 'fieldMap' },
  { key: 'hsnCode', label: 'HSN / SAC Code', type: 'string', required: true, group: 'fieldMap' },
  { key: 'shipFromStateCode', label: 'Ship From State', type: 'state', required: true, group: 'fieldMap' },
  { key: 'placeOfSupplyCode', label: 'Ship To State (Place of Supply)', type: 'state', required: true, group: 'fieldMap' },
  { key: 'taxableValue', label: 'Taxable Value (Tax Exclusive Gross)', type: 'number', required: true, group: 'fieldMap', defaultValue: null },
  { key: 'buyerGstin', label: 'Buyer GSTIN', type: 'gstin', required: false, group: 'fieldMap' },
  { key: 'buyerName', label: 'Buyer Name', type: 'string', required: false, group: 'fieldMap' },
  { key: 'sku', label: 'SKU', type: 'string', required: false, group: 'fieldMap' },
  { key: 'orderId', label: 'Order ID', type: 'string', required: false, group: 'fieldMap' },
  { key: 'sellerStateRaw', label: 'Bill From State', type: 'string', required: false, group: 'fieldMap' },
  { key: 'quantity', label: 'Quantity', type: 'number', required: false, group: 'fieldMap', defaultValue: 1 },
  { key: 'principalAmount', label: 'Principal Amount', type: 'number', required: false, group: 'fieldMap', defaultValue: 0 },
  { key: 'shippingAmount', label: 'Shipping Amount', type: 'number', required: false, group: 'fieldMap', defaultValue: 0 },
  { key: 'discountAmount', label: 'Item Promo Discount', type: 'number', required: false, group: 'fieldMap', defaultValue: 0 },
  { key: 'cgstRate', label: 'CGST Rate (%)', type: 'number', required: false, group: 'gstRateColumns' },
  { key: 'sgstRate', label: 'SGST Rate (%)', type: 'number', required: false, group: 'gstRateColumns' },
  { key: 'igstRate', label: 'IGST Rate (%)', type: 'number', required: false, group: 'gstRateColumns' },
  { key: 'gstRate', label: 'Combined GST Rate (%)', type: 'number', required: false, group: 'gstRateColumns' },
  { key: 'igst', label: 'IGST Tax Amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'cgst', label: 'CGST Tax Amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'sgst', label: 'SGST Tax Amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'total', label: 'Total Tax Amount', type: 'number', required: true, group: 'reportedTaxMap' },
  { key: 'creditNoteNumberColumn', label: 'Credit Note Number', type: 'string', required: false, group: 'creditNoteConfig' },
  { key: 'creditNoteDateColumn', label: 'Credit Note Date', type: 'date', required: false, group: 'creditNoteConfig' }
]);

export const REPORT_MAPPINGS = Object.freeze([
  {
    id: 'AMAZON_IN_MTR',
    templateKey: 'AMAZON_IN_MTR',
    version: 1,
    marketplace: 'AMAZON_IN',
    displayName: 'Amazon India GST Merchant Tax Report (MTR)',
    // Columns used to identify this report format from CSV headers
    signatureColumns: Object.freeze([
      'Seller Gstin',
      'Invoice Number',
      'Invoice Date',
      'Transaction Type',
      'Hsn/sac',
      'Ship From State',
      'Ship To State',
      'Tax Exclusive Gross'
    ]),
    minSignatureMatches: 4,
    // Strictly required headers; if any are missing, parsing fails explicitly without guessing
    requiredColumns: Object.freeze([
      'Seller Gstin',
      'Invoice Number',
      'Invoice Date',
      'Transaction Type',
      'Hsn/sac',
      'Ship From State',
      'Ship To State',
      'Tax Exclusive Gross',
      'Cgst Rate',
      'Sgst Rate',
      'Igst Rate',
      'Cgst Tax',
      'Sgst Tax',
      'Igst Tax',
      'Total Tax Amount',
      'Customer Bill To Gstid'
    ]),
    // Additional known headers in this Amazon report (mapped optionally or acknowledged as known metadata)
    knownOptionalColumns: Object.freeze([
      'Order Id',
      'Shipment Id',
      'Order Date',
      'Quantity',
      'Item Description',
      'Asin',
      'Sku',
      'Bill From State',
      'Ship To City',
      'Ship To Postal Code',
      'Invoice Amount',
      'Principal Amount',
      'Shipping Amount',
      'Item Promo Discount',
      'Buyer Name',
      'Credit Note No',
      'Credit Note Date'
    ]),
    // Direct 1-to-1 mappings from source header -> gst-engine common transaction model field
    fieldMap: Object.freeze({
      sellerGstin: { source: 'Seller Gstin', type: 'gstin' },
      invoiceNumber: { source: 'Invoice Number', type: 'string' },
      invoiceDate: { source: 'Invoice Date', type: 'date' },
      rawTransactionType: { source: 'Transaction Type', type: 'string' },
      transactionType: { source: 'Transaction Type', type: 'string' },
      orderId: { source: 'Order Id', type: 'string' },
      sellerStateRaw: { source: 'Bill From State', type: 'string' },
      shipFromStateCode: { source: 'Ship From State', type: 'state' },
      placeOfSupplyCode: { source: 'Ship To State', type: 'state' },
      buyerGstin: { source: 'Customer Bill To Gstid', type: 'gstin' },
      buyerName: { source: 'Buyer Name', type: 'string' },
      hsnCode: { source: 'Hsn/sac', type: 'string' },
      sku: { source: 'Sku', type: 'string' },
      quantity: { source: 'Quantity', type: 'number', defaultValue: 1 },
      principalAmount: { source: 'Principal Amount', type: 'number', defaultValue: 0 },
      shippingAmount: { source: 'Shipping Amount', type: 'number', defaultValue: 0 },
      discountAmount: { source: 'Item Promo Discount', type: 'number', defaultValue: 0 },
      taxableValue: { source: 'Tax Exclusive Gross', type: 'number', defaultValue: null }
    }),
    // Composite GST rate = sum of component rate columns
    gstRateColumns: Object.freeze(['Cgst Rate', 'Sgst Rate', 'Igst Rate']),
    // Reported tax breakdown mapped to gst-engine's `reportedTax` object
    reportedTaxMap: Object.freeze({
      igst: 'Igst Tax',
      cgst: 'Cgst Tax',
      sgst: 'Sgst Tax',
      total: 'Total Tax Amount'
    }),
    // Credit-note specific overrides when Credit Note No is populated on a refund/return row
    creditNoteConfig: Object.freeze({
      creditNoteNumberColumn: 'Credit Note No',
      creditNoteDateColumn: 'Credit Note Date',
      originalInvoiceColumn: 'Invoice Number'
    })
  }
]);
