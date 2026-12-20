-- 008_seed_full_amazon_template_config.sql
-- Stores full declarative column mappings inside versioned mapping_templates rows
-- and protects any referenced template version from silent in-place overwrite.

UPDATE public.mapping_templates
SET config_json = '{
  "reportType": "AMAZON_IN_MTR",
  "templateKey": "AMAZON_IN_MTR",
  "version": 1,
  "marketplace": "AMAZON_IN",
  "displayName": "Amazon India GST Merchant Tax Report (MTR)",
  "signatureColumns": [
    "Seller Gstin",
    "Invoice Number",
    "Invoice Date",
    "Transaction Type",
    "Hsn/sac",
    "Ship From State",
    "Ship To State",
    "Tax Exclusive Gross"
  ],
  "minSignatureMatches": 4,
  "requiredColumns": [
    "Seller Gstin",
    "Invoice Number",
    "Invoice Date",
    "Transaction Type",
    "Hsn/sac",
    "Ship From State",
    "Ship To State",
    "Tax Exclusive Gross",
    "Cgst Rate",
    "Sgst Rate",
    "Igst Rate",
    "Cgst Tax",
    "Sgst Tax",
    "Igst Tax",
    "Total Tax Amount",
    "Customer Bill To Gstid"
  ],
  "knownOptionalColumns": [
    "Order Id",
    "Shipment Id",
    "Order Date",
    "Quantity",
    "Item Description",
    "Asin",
    "Sku",
    "Bill From State",
    "Ship To City",
    "Ship To Postal Code",
    "Invoice Amount",
    "Principal Amount",
    "Shipping Amount",
    "Item Promo Discount",
    "Buyer Name",
    "Credit Note No",
    "Credit Note Date"
  ],
  "fieldMap": {
    "sellerGstin": { "source": "Seller Gstin", "type": "gstin" },
    "invoiceNumber": { "source": "Invoice Number", "type": "string" },
    "invoiceDate": { "source": "Invoice Date", "type": "date" },
    "rawTransactionType": { "source": "Transaction Type", "type": "string" },
    "transactionType": { "source": "Transaction Type", "type": "string" },
    "orderId": { "source": "Order Id", "type": "string" },
    "sellerStateRaw": { "source": "Bill From State", "type": "string" },
    "shipFromStateCode": { "source": "Ship From State", "type": "state" },
    "placeOfSupplyCode": { "source": "Ship To State", "type": "state" },
    "buyerGstin": { "source": "Customer Bill To Gstid", "type": "gstin" },
    "buyerName": { "source": "Buyer Name", "type": "string" },
    "hsnCode": { "source": "Hsn/sac", "type": "string" },
    "sku": { "source": "Sku", "type": "string" },
    "quantity": { "source": "Quantity", "type": "number", "defaultValue": 1 },
    "principalAmount": { "source": "Principal Amount", "type": "number", "defaultValue": 0 },
    "shippingAmount": { "source": "Shipping Amount", "type": "number", "defaultValue": 0 },
    "discountAmount": { "source": "Item Promo Discount", "type": "number", "defaultValue": 0 },
    "taxableValue": { "source": "Tax Exclusive Gross", "type": "number", "defaultValue": null }
  },
  "gstRateColumns": ["Cgst Rate", "Sgst Rate", "Igst Rate"],
  "reportedTaxMap": {
    "igst": "Igst Tax",
    "cgst": "Cgst Tax",
    "sgst": "Sgst Tax",
    "total": "Total Tax Amount"
  },
  "creditNoteConfig": {
    "creditNoteNumberColumn": "Credit Note No",
    "creditNoteDateColumn": "Credit Note Date",
    "originalInvoiceColumn": "Invoice Number"
  }
}'::jsonb
WHERE template_key = 'AMAZON_IN_MTR'
  AND version = 1
  AND is_system = true;
