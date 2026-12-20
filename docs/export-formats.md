# Accounting Export Specifications (Stage 10e — Tally, Zoho Books, Busy)

> **Status:** Draft specification from official vendor import documentation (no export generator code written yet; feature flag `FEATURE_ACCOUNTING_EXPORT=false` by default).  
> **Rule:** Never invent column names, XML tags, ledger names, or tax codes. Unclear items listed below must be confirmed against your accounting software setup / sample template before writing any code.

---

## 1. TallyPrime (Excel Mapping / Default Templates & XML Import)

### Verified from Official TallyHelp Specifications
TallyPrime supports GST Sales and Credit Note voucher imports via **two official paths**:

#### Path A — Native Excel Import (TallyPrime Release 4.0+)
- **Official source:** `Gateway of Tally > Alt+O (Import) > Manage > Sample Files > Transactions > Sales` (Default Templates) or custom `Mapping Templates` (`Import > Manage > Mapping Templates > Create > Transactions`).
- **Core documented columns / fields:**
  - `Voucher Date` (`DD-MM-YYYY` or native Excel date)
  - `Voucher Number` (unique invoice / credit note number)
  - `Party Name` (must match an existing Customer/Party ledger in TallyPrime)
  - Buyer / GST compliance fields: `Mailing Name`, `Address`, `State`, `Country`, `GST Registration Type` (`Regular`, `Composition`, `Unregistered/Consumer`, etc.), `GSTIN/UIN`
  - `Sales Ledger` (revenue ledger name)
  - `Item Name` / `Particulars`, `Quantity`, `Rate` (when recording inventory-mode invoices)
  - `Taxable Value` / `Amount`
  - GST Tax Ledgers (`CGST`, `SGST`, `IGST` amounts mapped to exact duties & taxes ledgers)
  - `Narration` (optional text remarks)
- **Arrangement modes:** Supports either **Multiple Rows** (one ledger/item posting per row sharing voucher header fields) or **Multiple Columns** (header fields + dedicated columns for taxable value, `CGST`, `SGST`, `IGST`).

#### Path B — Tally XML Voucher Import
- **Official envelope structure:**
  ```xml
  <ENVELOPE>
    <HEADER>
      <VERSION>1</VERSION>
      <TALLYREQUEST>Import</TALLYREQUEST>
      <TYPE>Data</TYPE>
      <ID>Vouchers</ID>
    </HEADER>
    <BODY>
      <DESC>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>Company Name</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </DESC>
      <DATA>
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER REMOTEID="" VCHTYPE="Sales" ACTION="Create">
            <DATE>YYYYMMDD</DATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>...</VOUCHERNUMBER>
            <PARTYLEDGERNAME>...</PARTYLEDGERNAME>
            <ALLLEDGERENTRIES.LIST>...</ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </DATA>
    </BODY>
  </ENVELOPE>
  ```
- **Critical constraint:** All referenced masters (Party ledgers, Sales ledgers, CGST/SGST/IGST tax ledgers, and Stock Items if inventory-enabled) **must already exist** inside TallyPrime before importing vouchers, otherwise import fails or pushes vouchers into GSTR "Uncertain Transactions".
- **Official verification guidance:** TallyHelp recommends manually creating one representative GST invoice inside TallyPrime and exporting it (`Alt+E > Current > XML`) to inspect exact company-specific GST/UDF tags.

### What Is Unclear / Needs Confirmation Before Building Tally Export
1. **Excel vs XML:** Do you want TallyPrime 4.0+ Excel template export, Tally XML (`<ENVELOPE>`) export, or both?
2. **Accounting Voucher vs Item Invoice:** Should vouchers be Accounting-only (ledger allocations without stock items) or Item-Invoice mode (using Amazon `SKU` / `HSN` as Stock Item masters)?
3. **Exact Tally Master Ledger Names:** What are your exact ledger names for:
   - Sales accounts (single `"Amazon Sales"` vs rate-wise `"Sales GST 18%"`, `"Sales GST 5%"`)
   - Output tax ledgers (`"Output CGST"` vs `"CGST"`, `"SGST"`, `"IGST"`, `"UTGST"`, `"Cess"`)
   - B2C party ledger (consolidated `"Amazon B2C Customers"` vs state-wise vs individual buyer names)
   - Company name (`SVCURRENTCOMPANY` if exporting XML)
4. **Credit Notes / Returns (`CDNR`, `CDNUR`, `B2CS_REFUND`):** Export as `VCHTYPE="Credit Note"` with positive/negative Tally sign convention and original invoice reference tag, or separate treatment?
5. **Exact Official Sample:** Can you share one exported XML voucher (`Alt+E > Current > XML`) or the Default Sales Excel template downloaded from your TallyPrime installation?

---

## 2. Zoho Books India (CSV / XLS Import for Invoices & Credit Notes)

### Verified from Official Zoho Books India Help Documentation
- **Official modules:**
  - `Sales > Invoices > More > Import Invoices` (UTF-8 CSV/XLS)
  - `Sales > Credit Notes > More > Import Credit Notes` (UTF-8 CSV/XLS)
- **Mandatory & India-GST fields documented by Zoho Books India:**
  - `Invoice Number` (or auto-generated if configured) / `Credit Note Number`
  - `Invoice Date` / `Credit Note Date` (`yyyy-mm-dd` or `dd-mm-yyyy`, matched during import step)
  - `Customer Name` (matches existing customer or auto-creates if enabled)
  - `GST Treatment` (exact enum values documented by Zoho Books India):
    - `business_registered_regular`
    - `business_registered_composition`
    - `business_sez`
    - `business_unregistered`
    - `consumer`
    - `overseas`
  - `Place of Supply` (**2-letter alpha state/UT code**, e.g. `TN`, `KA`, `MH`, `DL` — differs from GSTFlow's internal 2-digit numeric GST state codes like `33`, `29`, `27`, `07`)
  - `Customer GSTIN` (required when `GST Treatment` is registered)
  - `Reference Invoice` / `Reference Number` (for Credit Notes referencing the original invoice)
  - Line item fields: `Item Name`, `Quantity`, `Rate` / `Item Price`, `Tax Name` / `Tax %` (`IGST` vs `CGST`/`SGST` driven by org state vs `Place of Supply`)
- **Critical constraint:** Exact column headers vary slightly by Zoho Books India org settings; Zoho directs users to click **"Download Sample CSV File"** inside `Import Invoices` and `Import Credit Notes`.

### What Is Unclear / Needs Confirmation Before Building Zoho Books Export
1. **Live Zoho Org Sample CSV:** Can you download and share the exact `Sample CSV` for **Invoices** and **Credit Notes** from your Zoho Books India account (`HSN/SAC`, `Item Tax`, `Is Inclusive Tax`, `Discount`, etc.)?
2. **Tax Name / Tax Group Strings:** In Zoho Books India, what exact `Tax Name` values exist in your org (e.g., `GST18` vs `IGST18`, or `Output IGST 18%`)?
3. **2-Letter Alpha Codes for Special UTs:** Confirm Zoho's accepted 2-letter codes in your org for Ladakh (`38`), merged Dadra & Nagar Haveli and Daman & Diu (`26`), and Other Territory (`97`).
4. **B2C Customer Representation:** Map unregistered B2C rows to one consolidated customer (e.g. `"Amazon B2C Customer"`) or individual buyer names from the report?
5. **Credit Note Refunds without Original Invoice (`B2CS_REFUND`):** Zoho `Reference Invoice` matches an existing invoice in Zoho; confirm how prior-period refunds (where the original sale isn't in Zoho) should set `Reference Invoice`.

---

## 3. Busy Accounting Software (Excel Mapping Utility & XML Import)

### Verified from Official Busy Accounting Documentation
- **Official paths:**
  - `Administration > Data Export / Import > Import Vouchers from Excel / Google Sheet`
  - `Administration > Data Export / Import` (Busy XML / Tally-compatible XML)
- **How Busy handles Excel imports:** Busy does **not** mandate one rigid fixed column order; instead users define/save a column mapping format (`.FMT`) mapping Excel columns to Busy voucher fields:
  - Header/party fields: `Voucher Date`, `Voucher Number`, `Party Name`, `Sales/Purchase Type` (e.g. `Local GST`, `Interstate GST`)
  - Item/amount fields: `Item Name`, `Qty`, `Price` / `Amount`
  - Tax fields: `CGST`, `SGST`, `IGST` (or derived via Busy `Sale Type` configuration)
- **Critical constraints:**
  - Account Masters (Party, Sales, Tax ledgers) and Item Masters (with HSN and units) **must already exist** in Busy.
  - Multi-line invoices group rows by identical `Voucher Number` and `Voucher Date`.

### What Is Unclear / Needs Confirmation Before Building Busy Export
1. **Excel vs Busy XML:** Do you use Busy's Excel Voucher Import (`Import Vouchers from Excel`) or XML import?
2. **Exact `Sale Type` Strings:** Busy relies heavily on exact company-specific `Sale Type` strings (e.g., `L/GST-18%`, `I/GST-18%`, `CGST/SGST`, `GST-Exempt`). What are your exact configured `Sale Type` names?
3. **Existing `.FMT` / Sample Sheet:** Can your CA share the column list or `.FMT` configuration currently used for Busy imports so GSTFlow matches your exact Busy layout without guessing?

---

## 4. Cross-System Accounting Decisions Needed (Applies to All Three)

1. **Row Inclusion Scope:** Should accounting exports include ONLY reportable, non-`ERROR`, owner-`Reviewed` transactions (excluding `ERROR` and `CANCELLED` rows), or also export `CANCELLED` invoices as cancelled zero-value vouchers?
2. **Multi-Line Invoice Grouping:** When the same `Invoice Number` appears across multiple SKU lines in a marketplace CSV, should it export as one grouped multi-line voucher or separate voucher rows?
3. **B2CS Consolidation vs Invoice-Level Export:** Do you want invoice-by-invoice entries for B2CS (`B2CS` + `B2CS_REFUND`), or a single state/rate-wise daily/monthly summary voucher for B2CS and invoice-level vouchers only for `B2B` / `B2CL` / `CDNR` / `CDNUR`?
4. **Rounding Adjustment:** If marketplace `Invoice Amount` differs by ₹0.01 from `Taxable + Computed Tax`, should a `Round Off` ledger line be included?
