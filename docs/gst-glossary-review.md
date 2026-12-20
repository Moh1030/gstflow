# GSTFlow Bilingual Glossary (English / Hindi Review Sheet)

**Policy:** GST statutory terms and accounting concepts are **never machine-translated** into Hindi without review.  
In [`frontend/src/i18n/gstGlossary.json`](../frontend/src/i18n/gstGlossary.json), every entry stays in English inside the Hindi (`hi`) interface until `"reviewed": true` and a verified `"hiReviewed"` translation are approved.

| Term Key | English Label (`en`) | Reviewed Hindi (`hiReviewed`) | Reviewed? | Notes |
|---|---|---|---|---|
| `gstin` | `GSTIN` | _Pending review_ | `false` | Statutory acronym; typically kept as `GSTIN`. |
| `gstr1` | `GSTR-1` | _Pending review_ | `false` | Official form name `GSTR-1`. |
| `taxableValue` | `Taxable value` | _Pending review_ | `false` | Confirm Hindi accounting term before enabling. |
| `totalTax` | `Total tax` | _Pending review_ | `false` | Confirm Hindi accounting term before enabling. |
| `invoiceTotal` | `Invoice total` | _Pending review_ | `false` | Confirm Hindi accounting term before enabling. |
| `placeOfSupply` | `Place of supply` | _Pending review_ | `false` | Legal CGST/IGST phrasing (`आपूर्ति का स्थान`) requires CA sign-off. |
| `creditNote` | `Credit note` | _Pending review_ | `false` | Legal Section 34 document name; confirm before translating. |
| `igst` / `cgst` / `sgst` / `utgst` | `IGST` / `CGST` / `SGST` / `UTGST` | _Pending review_ | `false` | Statutory tax heads; typically retained in English. |
| `hsn` | `HSN` | _Pending review_ | `false` | Tariff nomenclature code; typically retained as `HSN`. |
| `b2b` / `b2cs` / `b2cl` / `cdnr` / `cdnur` | `B2B` / `B2CS` / `B2CL` / `CDNR` / `CDNUR` | _Pending review_ | `false` | GSTR-1 return schedule codes. |
| `reconciled` | `Reconciled` | _Pending review_ | `false` | Financial ledger state; confirm approved Hindi term. |
