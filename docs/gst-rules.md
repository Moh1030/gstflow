# GST Rules & CA Verification Checklist

All tax rules in `gst-engine` are stored in versioned configurations (`gst-engine/rules/taxRulesConfig.js`) with `valid_from` and `valid_to` dates—never hardcoded inside calculation or classification functions.

## Implemented Rules (Versioned)
1. **Supply Type (`determineSupplyType`)**
   - `INTRASTATE`: `shipFromStateCode === placeOfSupplyCode`
   - `INTERSTATE`: `shipFromStateCode !== placeOfSupplyCode`
   - `NONE`: `CANCELLED` transactions (zero tax liability)
   - `UNKNOWN`: Missing or invalid state code → flagged as `NEEDS_REVIEW`
2. **Tax Split (`calculateTax`)**
   - `INTERSTATE` → `IGST`
   - `INTRASTATE` → `CGST` (50%) + `SGST` or `UTGST` (50%, remainder-safe to prevent paise rounding drift)
3. **Reporting Categories (`classifyTransaction`)**
   - `B2B`: Sale with valid 15-character buyer GSTIN
   - `CDNR`: Credit note with valid 15-character buyer GSTIN
   - `B2CL`: Interstate B2C sale above `b2clThresholdInr`
   - `CDNUR`: Interstate B2C credit note above `b2clThresholdInr`
   - `B2CS`: Other B2C sales
   - `B2CS_REFUND`: B2C credit notes at/below `b2clThresholdInr` or intrastate
   - `CANCELLED`: Cancelled orders
   - `NEEDS_REVIEW`: Any uncertain or invalid classification (never guessed silently)
   - `table14Applicable`: Boolean flag for Section 9(5) / E-commerce Operator supplies (does not replace invoice-level reporting)
4. **GSTIN Validation (`validateGstin`)**
   - Validates 15-character structure, valid GST state code, and Mod-36 check digit.

## Items Requiring CA Verification (`TODO: CA verification`)
- **B2CL Threshold:** Confirm the applicable `b2clThresholdInr` (currently configured at `250000` INR invoice value) for the seller's filing period.
- **B2CS Credit Notes (`B2CS_REFUND`):** Confirm whether small unregistered returns are netted state+rate-wise in GSTR-1 Table 7 (`B2CS`) rather than reported in `CDNUR`.
- **Union Territory Tax (`UTGST` vs `SGST`):** Confirm treatment for Jammu & Kashmir (`01`), Ladakh (`38`), Dadra & Nagar Haveli and Daman & Diu (`26` vs legacy `25`), and `97` (Other Territory).
- **Rate Slabs per Period:** Confirm `allowedRates` in `IN_GST_2017_V1` (`valid_from: 2017-07-01` to `2025-09-21`) and `IN_GST_2025_V2` (`valid_from: 2025-09-22`) against official CBIC notifications for the seller's HSN codes.
- **HSN Digit Length:** Confirm 4-digit vs 6-digit mandatory HSN length requirement based on the seller's aggregate annual turnover.
- **UIN / Special GSTIN Entities:** Confirm whether specialized entities (e.g. UN bodies / UIN) can differ at positions 13–14 of the 15-char GSTIN.
