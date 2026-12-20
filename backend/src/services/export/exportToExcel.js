import ExcelJS from 'exceljs';
import { round2 } from '@gstflow/gst-engine';
import { loadCaChecklistAssumptions } from './caChecklistReader.js';
import {
  computeWorkbookContentDigest,
  signDigestEd25519
} from './signingService.js';
import { sanitizeSpreadsheetCell, sanitizeRowValues } from './spreadsheetSanitizer.js';
import {
  DISCLAIMER_TEXT,
  PREP_TABLE_BANNER,
  INR_CURRENCY_FORMAT,
  INTEGER_FORMAT,
  FILLS,
  FONTS,
  THIN_BORDER,
  money,
  colLetter,
  isTransactionReportable,
  derivePeriodLabel,
  styleBannerRow,
  styleTableHeaderRow,
  styleDataRow,
  styleTotalRow,
  autoFitColumns
} from './sheetFormatters.js';

function formatIssuesText(issues = []) {
  if (!issues.length) return '';
  return issues.map((i) => `[${i.severity}] ${i.code}: ${i.message}`).join(' | ');
}

function classifyExclusionReason(tx) {
  const issues = tx.validation?.issues || [];
  if (tx.classification?.gstCategory === 'CANCELLED') return 'Cancelled';
  if (
    issues.some(
      (i) => i.code === 'DUPLICATE_INVOICE' || i.code === 'DUPLICATE_INVOICE_LINE'
    )
  ) {
    return 'Duplicate';
  }
  if (tx.classification?.gstCategory === 'NEEDS_REVIEW') return 'Needs Review';
  if (tx.validation?.status === 'ERROR') return 'Validation Error';
  return 'Excluded';
}

function addTransactionsSheet(workbook, transactions) {
  const ws = workbook.addWorksheet('Transactions');
  const headers = [
    'Row #',
    'Status',
    'Invoice / CN No',
    'Original Invoice No',
    'Invoice Date (IST)',
    'Transaction Type',
    'GST Category',
    'Supply Type',
    'Reportable?',
    'Buyer GSTIN',
    'Supplier State',
    'Ship-From State',
    'Place of Supply',
    'HSN',
    'SKU',
    'GST Rate (%)',
    'Taxable Value',
    'Reported CGST',
    'Reported SGST',
    'Reported IGST',
    'Reported Total Tax',
    'Computed CGST',
    'Computed SGST',
    'Computed IGST',
    'Computed UTGST',
    'Computed Cess',
    'Computed Total Tax',
    'Invoice Total',
    'Diff CGST',
    'Diff SGST',
    'Diff IGST',
    'Diff Total Tax',
    'Flags',
    'Edited?'
  ];

  const headerRow = ws.getRow(1);
  headerRow.values = headers;
  styleTableHeaderRow(headerRow, headers.length);

  const currencyCols = [17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];

  transactions.forEach((tx, idx) => {
    const r = idx + 2;
    const calc = tx.calculatedTax || {};
    const rep = tx.reportedTax || null;
    const reportable = isTransactionReportable(tx);

    const repCgst = rep ? money(rep.cgst) : null;
    const repSgst = rep ? money(rep.sgst) : null;
    const repIgst = rep ? money(rep.igst) : null;
    const repTotal = rep ? money(rep.total) : null;

    const compCgst = money(calc.cgst);
    const compSgst = money(calc.sgst);
    const compIgst = money(calc.igst);
    const compUtgst = money(calc.utgst);
    const compCess = money(calc.cess);
    const compTotal = money(calc.totalTax);

    const diffResult = (a, b) => (a === null || b === null ? 0 : round2(a - b));

    const row = ws.getRow(r);
    row.values = sanitizeRowValues([
      tx.rowIndex ?? idx + 1,
      tx.validation?.status || 'UNKNOWN',
      tx.invoiceNumber || '',
      tx.originalInvoiceNumber || '',
      tx.invoiceDate || '',
      tx.rawTransactionType || tx.transactionType || '',
      tx.classification?.gstCategory || '',
      tx.classification?.supplyType || '',
      reportable ? 'YES' : 'NO',
      tx.buyerGstin || '',
      tx.supplierStateCode || '',
      tx.shipFromStateCode || '',
      tx.placeOfSupplyCode || '',
      tx.hsnCode || '',
      tx.sku || '',
      tx.gstRate !== null && tx.gstRate !== undefined && Number.isFinite(Number(tx.gstRate))
        ? round2(Number(tx.gstRate))
        : null,
      money(calc.taxableValue),
      repCgst,
      repSgst,
      repIgst,
      repTotal,
      compCgst,
      compSgst,
      compIgst,
      compUtgst,
      compCess,
      compTotal,
      money(calc.invoiceTotal),
      {
        formula: `IF(OR(ISBLANK(R${r}),ISBLANK(V${r})),0,R${r}-V${r})`,
        result: diffResult(repCgst, compCgst)
      },
      {
        formula: `IF(OR(ISBLANK(S${r}),ISBLANK(W${r})),0,S${r}-W${r})`,
        result: diffResult(repSgst, compSgst)
      },
      {
        formula: `IF(OR(ISBLANK(T${r}),ISBLANK(X${r})),0,T${r}-X${r})`,
        result: diffResult(repIgst, compIgst)
      },
      {
        formula: `IF(OR(ISBLANK(U${r}),ISBLANK(AA${r})),0,U${r}-AA${r})`,
        result: diffResult(repTotal, compTotal)
      },
      formatIssuesText(tx.validation?.issues),
      tx.isEdited || tx.is_edited ? 'Edited' : 'No'
    ]);

    const status = tx.validation?.status;
    const statusFill =
      status === 'ERROR' ? FILLS.ERROR : status === 'WARNING' ? FILLS.WARNING : null;
    styleDataRow(row, headers.length, currencyCols, statusFill);
  });

  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length }
  };
  autoFitColumns(ws, 10, 44);

  return {
    sheetName: 'Transactions',
    firstDataRow: 2,
    lastDataRow: Math.max(2, transactions.length + 1),
    hasRows: transactions.length > 0
  };
}

function addCategorySheet(workbook, sheetName, rows) {
  const ws = workbook.addWorksheet(sheetName);
  const headers = [
    'Row #',
    'GST Category',
    'Invoice / CN No',
    'Original Invoice No',
    'Invoice Date (IST)',
    'Buyer GSTIN',
    'Buyer Name',
    'Place of Supply',
    'Supply Type',
    'HSN',
    'GST Rate (%)',
    'Taxable Value',
    'IGST',
    'CGST',
    'SGST',
    'UTGST',
    'Cess',
    'Total Tax',
    'Invoice Total',
    'Edited?'
  ];

  styleBannerRow(ws, 1, headers.length, PREP_TABLE_BANNER);
  const headerRow = ws.getRow(2);
  headerRow.values = headers;
  styleTableHeaderRow(headerRow, headers.length);

  const currencyCols = [12, 13, 14, 15, 16, 17, 18, 19];
  const sums = {
    taxable: 0,
    igst: 0,
    cgst: 0,
    sgst: 0,
    utgst: 0,
    cess: 0,
    totalTax: 0,
    invoiceTotal: 0
  };

  rows.forEach((tx, idx) => {
    const r = idx + 3;
    const calc = tx.calculatedTax || {};
    const taxable = money(calc.taxableValue) || 0;
    const igst = money(calc.igst) || 0;
    const cgst = money(calc.cgst) || 0;
    const sgst = money(calc.sgst) || 0;
    const utgst = money(calc.utgst) || 0;
    const cess = money(calc.cess) || 0;
    const totalTax = money(calc.totalTax) || 0;
    const invTotal = money(calc.invoiceTotal) || 0;

    sums.taxable = round2(sums.taxable + taxable);
    sums.igst = round2(sums.igst + igst);
    sums.cgst = round2(sums.cgst + cgst);
    sums.sgst = round2(sums.sgst + sgst);
    sums.utgst = round2(sums.utgst + utgst);
    sums.cess = round2(sums.cess + cess);
    sums.totalTax = round2(sums.totalTax + totalTax);
    sums.invoiceTotal = round2(sums.invoiceTotal + invTotal);

    const row = ws.getRow(r);
    row.values = sanitizeRowValues([
      tx.rowIndex ?? idx + 1,
      tx.classification?.gstCategory || '',
      tx.invoiceNumber || '',
      tx.originalInvoiceNumber || '',
      tx.invoiceDate || '',
      tx.buyerGstin || '',
      tx.buyerName || '',
      tx.placeOfSupplyCode || '',
      tx.classification?.supplyType || '',
      tx.hsnCode || '',
      tx.gstRate !== null && tx.gstRate !== undefined ? round2(Number(tx.gstRate)) : null,
      taxable,
      igst,
      cgst,
      sgst,
      utgst,
      cess,
      totalTax,
      invTotal,
      tx.isEdited || tx.is_edited ? 'Edited' : 'No'
    ]);
    const statusFill = tx.validation?.status === 'WARNING' ? FILLS.WARNING : null;
    styleDataRow(row, headers.length, currencyCols, statusFill);
  });

  const firstRow = 3;
  const lastRow = rows.length + 2;
  const totalRowIdx = lastRow + 1;
  const totalRow = ws.getRow(totalRowIdx);
  const sumVals = [
    sums.taxable,
    sums.igst,
    sums.cgst,
    sums.sgst,
    sums.utgst,
    sums.cess,
    sums.totalTax,
    sums.invoiceTotal
  ];

  totalRow.getCell(1).value = 'Total';
  currencyCols.forEach((colIdx, i) => {
    const col = colLetter(colIdx);
    totalRow.getCell(colIdx).value = {
      formula: `SUM(${col}${firstRow}:${col}${lastRow})`,
      result: sumVals[i]
    };
  });
  styleTotalRow(totalRow, headers.length, currencyCols);

  ws.views = [{ state: 'frozen', ySplit: 2 }];
  ws.autoFilter = {
    from: { row: 2, column: 1 },
    to: { row: 2, column: headers.length }
  };
  autoFitColumns(ws, 10, 38);
}

function addSummaryBreakdownSheet(workbook, sheetName, headers, rows, keyExtractor) {
  const ws = workbook.addWorksheet(sheetName);
  styleBannerRow(ws, 1, headers.length, PREP_TABLE_BANNER);
  const headerRow = ws.getRow(2);
  headerRow.values = headers;
  styleTableHeaderRow(headerRow, headers.length);

  const keyColCount = headers.length - 9; // Count + 8 money cols at end
  const countCol = keyColCount + 1;
  const currencyCols = Array.from({ length: 8 }, (_, i) => countCol + 1 + i);

  const sums = {
    count: 0,
    taxable: 0,
    igst: 0,
    cgst: 0,
    sgst: 0,
    utgst: 0,
    cess: 0,
    totalTax: 0,
    invoiceTotal: 0
  };

  rows.forEach((item, idx) => {
    const r = idx + 3;
    const cnt = Number(item.count || 0);
    const taxable = money(item.taxableValue) || 0;
    const igst = money(item.igst) || 0;
    const cgst = money(item.cgst) || 0;
    const sgst = money(item.sgst) || 0;
    const utgst = money(item.utgst) || 0;
    const cess = money(item.cess) || 0;
    const totalTax = money(item.totalTax) || 0;
    const invTotal = money(item.invoiceTotal) || 0;

    sums.count += cnt;
    sums.taxable = round2(sums.taxable + taxable);
    sums.igst = round2(sums.igst + igst);
    sums.cgst = round2(sums.cgst + cgst);
    sums.sgst = round2(sums.sgst + sgst);
    sums.utgst = round2(sums.utgst + utgst);
    sums.cess = round2(sums.cess + cess);
    sums.totalTax = round2(sums.totalTax + totalTax);
    sums.invoiceTotal = round2(sums.invoiceTotal + invTotal);

    const row = ws.getRow(r);
    row.values = sanitizeRowValues([
      ...keyExtractor(item),
      cnt,
      taxable,
      igst,
      cgst,
      sgst,
      utgst,
      cess,
      totalTax,
      invTotal
    ]);
    styleDataRow(row, headers.length, currencyCols);
    row.getCell(countCol).numFmt = INTEGER_FORMAT;
    row.getCell(countCol).alignment = { vertical: 'middle', horizontal: 'right' };
  });

  const firstRow = 3;
  const lastRow = Math.max(3, rows.length + 2);
  const totalRowIdx = rows.length > 0 ? lastRow + 1 : 3;
  const totalRow = ws.getRow(totalRowIdx);

  totalRow.getCell(1).value = 'Total';
  if (rows.length > 0) {
    const countColLetter = colLetter(countCol);
    totalRow.getCell(countCol).value = {
      formula: `SUM(${countColLetter}${firstRow}:${countColLetter}${lastRow})`,
      result: sums.count
    };
    const sumVals = [
      sums.taxable,
      sums.igst,
      sums.cgst,
      sums.sgst,
      sums.utgst,
      sums.cess,
      sums.totalTax,
      sums.invoiceTotal
    ];
    currencyCols.forEach((colIdx, i) => {
      const col = colLetter(colIdx);
      totalRow.getCell(colIdx).value = {
        formula: `SUM(${col}${firstRow}:${col}${lastRow})`,
        result: sumVals[i]
      };
    });
  } else {
    totalRow.getCell(countCol).value = 0;
    currencyCols.forEach((colIdx) => {
      totalRow.getCell(colIdx).value = 0;
    });
  }
  styleTotalRow(totalRow, headers.length, currencyCols);
  totalRow.getCell(countCol).numFmt = INTEGER_FORMAT;
  totalRow.getCell(countCol).alignment = { vertical: 'middle', horizontal: 'right' };

  ws.views = [{ state: 'frozen', ySplit: 2 }];
  ws.autoFilter = {
    from: { row: 2, column: 1 },
    to: { row: 2, column: headers.length }
  };
  autoFitColumns(ws, 12, 34);

  return {
    sheetName,
    totalRowIdx,
    taxableCol: colLetter(currencyCols[0]),
    igstCol: colLetter(currencyCols[1]),
    cgstCol: colLetter(currencyCols[2]),
    sgstCol: colLetter(currencyCols[3]),
    utgstCol: colLetter(currencyCols[4]),
    cessCol: colLetter(currencyCols[5]),
    totalTaxCol: colLetter(currencyCols[6]),
    invoiceTotalCol: colLetter(currencyCols[7])
  };
}

function addErrorsAndWarningsSheet(workbook, transactions) {
  const ws = workbook.addWorksheet('Errors & Warnings');
  const headers = [
    'Row #',
    'Severity',
    'Invoice / CN No',
    'Issue Code',
    'Field',
    'Message',
    'GST Category',
    'Taxable Value',
    'Reported Total Tax',
    'Computed Total Tax',
    'Invoice Total'
  ];

  const headerRow = ws.getRow(1);
  headerRow.values = headers;
  styleTableHeaderRow(headerRow, headers.length);

  const currencyCols = [8, 9, 10, 11];
  let r = 2;

  for (const tx of transactions) {
    const issues = (tx.validation?.issues || []).filter(
      (i) => i.severity === 'ERROR' || i.severity === 'WARNING'
    );
    for (const issue of issues) {
      const row = ws.getRow(r);
      row.values = sanitizeRowValues([
        tx.rowIndex ?? '',
        issue.severity,
        tx.invoiceNumber || '',
        issue.code,
        issue.field || '',
        issue.message,
        tx.classification?.gstCategory || '',
        money(tx.calculatedTax?.taxableValue),
        tx.reportedTax ? money(tx.reportedTax.total) : null,
        money(tx.calculatedTax?.totalTax),
        money(tx.calculatedTax?.invoiceTotal)
      ]);
      const fill = issue.severity === 'ERROR' ? FILLS.ERROR : FILLS.WARNING;
      styleDataRow(row, headers.length, currencyCols, fill);
      r += 1;
    }
  }

  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length }
  };
  autoFitColumns(ws, 12, 54);
}

function addExcludedSheet(workbook, excludedTransactions) {
  const ws = workbook.addWorksheet('Excluded');
  const headers = [
    'Row #',
    'Exclusion Category',
    'Status',
    'Invoice / CN No',
    'Invoice Date (IST)',
    'Transaction Type',
    'GST Category',
    'Taxable Value',
    'Reported Total Tax',
    'Computed Total Tax',
    'Invoice Total',
    'Reasons / Flags'
  ];

  const headerRow = ws.getRow(1);
  headerRow.values = headers;
  styleTableHeaderRow(headerRow, headers.length);

  const currencyCols = [8, 9, 10, 11];
  const sums = { taxable: 0, repTax: 0, compTax: 0, invTotal: 0 };

  excludedTransactions.forEach((tx, idx) => {
    const r = idx + 2;
    const taxable = money(tx.calculatedTax?.taxableValue);
    const repTax = tx.reportedTax ? money(tx.reportedTax.total) : null;
    const compTax = money(tx.calculatedTax?.totalTax);
    const invTotal = money(tx.calculatedTax?.invoiceTotal);

    sums.taxable = round2(sums.taxable + (taxable || 0));
    sums.repTax = round2(sums.repTax + (repTax || 0));
    sums.compTax = round2(sums.compTax + (compTax || 0));
    sums.invTotal = round2(sums.invTotal + (invTotal || 0));

    const row = ws.getRow(r);
    row.values = sanitizeRowValues([
      tx.rowIndex ?? idx + 1,
      classifyExclusionReason(tx),
      tx.validation?.status || '',
      tx.invoiceNumber || '',
      tx.invoiceDate || '',
      tx.rawTransactionType || tx.transactionType || '',
      tx.classification?.gstCategory || '',
      taxable,
      repTax,
      compTax,
      invTotal,
      formatIssuesText(tx.validation?.issues)
    ]);

    const fill = tx.validation?.status === 'ERROR' ? FILLS.ERROR : null;
    styleDataRow(row, headers.length, currencyCols, fill);
  });

  const firstRow = 2;
  const lastRow = Math.max(2, excludedTransactions.length + 1);
  const totalRowIdx = excludedTransactions.length > 0 ? lastRow + 1 : 2;
  const totalRow = ws.getRow(totalRowIdx);

  totalRow.getCell(1).value = 'Total';
  const sumVals = [sums.taxable, sums.repTax, sums.compTax, sums.invTotal];
  currencyCols.forEach((colIdx, i) => {
    if (excludedTransactions.length > 0) {
      const col = colLetter(colIdx);
      totalRow.getCell(colIdx).value = {
        formula: `SUM(${col}${firstRow}:${col}${lastRow})`,
        result: sumVals[i]
      };
    } else {
      totalRow.getCell(colIdx).value = 0;
    }
  });
  styleTotalRow(totalRow, headers.length, currencyCols);

  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length }
  };
  autoFitColumns(ws, 12, 48);

  return {
    sheetName: 'Excluded',
    totalRowIdx,
    taxableCol: 'H',
    repTaxCol: 'I',
    compTaxCol: 'J',
    invTotalCol: 'K'
  };
}

function addAssumptionsSheet(workbook, assumptions) {
  const ws = workbook.addWorksheet('Assumptions');
  const headers = [
    '#',
    'Rule / Topic',
    'Summary',
    'Where in Code',
    'Current Behaviour',
    'Question for CA',
    'CA Review Notes'
  ];

  const headerRow = ws.getRow(1);
  headerRow.values = headers;
  styleTableHeaderRow(headerRow, headers.length);

  assumptions.forEach((item, idx) => {
    const r = idx + 2;
    const row = ws.getRow(r);
    row.values = [
      item.index ?? idx + 1,
      item.title || '',
      item.rule || '',
      item.codeLocation || '',
      item.currentBehaviour || '',
      item.questionForCa || '',
      ''
    ];
    styleDataRow(row, headers.length);
    for (let c = 1; c <= headers.length; c += 1) {
      row.getCell(c).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
    }
  });

  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 30;
  ws.getColumn(3).width = 34;
  ws.getColumn(4).width = 36;
  ws.getColumn(5).width = 48;
  ws.getColumn(6).width = 48;
  ws.getColumn(7).width = 24;
}

function populateSummarySheet(ws, batchResult, refs, options) {
  const { transactions, summaries } = batchResult;
  const periodLabel = derivePeriodLabel(transactions, options.period);
  const reportLabel =
    options.reportMeta?.reportDisplayName || 'Processed GST Transaction Batch';

  ws.getRow(1).getCell(1).value = 'GSTFlow — GST Preparation Summary';
  ws.getRow(1).getCell(1).font = FONTS.TITLE;
  ws.mergeCells(1, 1, 1, 5);
  ws.getRow(1).height = 24;

  styleBannerRow(ws, 2, 5, DISCLAIMER_TEXT);

  ws.getRow(3).values = ['Period', periodLabel];
  ws.getRow(4).values = ['Source Report', reportLabel];
  [3, 4].forEach((r) => {
    ws.getRow(r).getCell(1).font = FONTS.TOTAL;
    ws.getRow(r).getCell(2).font = FONTS.BODY;
  });

  const txRef = refs.transactions;
  const txFirst = txRef.firstDataRow;
  const txLast = txRef.lastDataRow;

  // Section 1: Row Counts by Status
  ws.getRow(6).getCell(1).value = '1. Row Counts by Status';
  ws.getRow(6).getCell(1).font = FONTS.SECTION;

  const statusHeader = ws.getRow(7);
  statusHeader.values = ['Metric', 'Count'];
  styleTableHeaderRow(statusHeader, 2);

  const reportableCount = transactions.filter(isTransactionReportable).length;
  const excludedCount = transactions.length - reportableCount;

  const statusRows = [
    [
      'VALID',
      {
        formula: `COUNTIF(Transactions!$B$${txFirst}:$B$${txLast},"VALID")`,
        result: summaries.statusCounts.VALID || 0
      },
      null
    ],
    [
      'WARNING',
      {
        formula: `COUNTIF(Transactions!$B$${txFirst}:$B$${txLast},"WARNING")`,
        result: summaries.statusCounts.WARNING || 0
      },
      FILLS.WARNING
    ],
    [
      'ERROR',
      {
        formula: `COUNTIF(Transactions!$B$${txFirst}:$B$${txLast},"ERROR")`,
        result: summaries.statusCounts.ERROR || 0
      },
      FILLS.ERROR
    ],
    [
      'Total Rows',
      { formula: 'SUM(B8:B10)', result: summaries.totalRows },
      FILLS.TOTAL
    ],
    [
      'Reportable Rows',
      {
        formula: `COUNTIF(Transactions!$I$${txFirst}:$I$${txLast},"YES")`,
        result: reportableCount
      },
      null
    ],
    [
      'Excluded Rows',
      {
        formula: `COUNTIF(Transactions!$I$${txFirst}:$I$${txLast},"NO")`,
        result: excludedCount
      },
      null
    ]
  ];

  statusRows.forEach(([label, formulaObj, fill], idx) => {
    const r = 8 + idx;
    const row = ws.getRow(r);
    row.values = [label, formulaObj];
    styleDataRow(row, 2, [], fill);
    if (label === 'Total Rows') {
      row.getCell(1).font = FONTS.TOTAL;
      row.getCell(2).font = FONTS.TOTAL;
    }
    row.getCell(2).numFmt = INTEGER_FORMAT;
    row.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
  });

  // Section 2: Reportable Totals (Auditable Formulas)
  ws.getRow(15).getCell(1).value = '2. Reportable Totals (Formula-Audited)';
  ws.getRow(15).getCell(1).font = FONTS.SECTION;

  const totHeader = ws.getRow(16);
  totHeader.values = ['Tax / Value Component', 'Reportable Total (₹)', 'HSN Summary Cross-Check (₹)'];
  styleTableHeaderRow(totHeader, 3);

  const rep = summaries.reportableTotals;
  const hsnRef = refs.hsn;
  const reportableComponents = [
    ['Taxable Value', 'Q', hsnRef.taxableCol, money(rep.taxableValue) || 0],
    ['IGST', 'X', hsnRef.igstCol, money(rep.igst) || 0],
    ['CGST', 'V', hsnRef.cgstCol, money(rep.cgst) || 0],
    ['SGST', 'W', hsnRef.sgstCol, money(rep.sgst) || 0],
    ['UTGST', 'Y', hsnRef.utgstCol, money(rep.utgst) || 0],
    ['Cess', 'Z', hsnRef.cessCol, money(rep.cess) || 0],
    ['Total Tax', 'AA', hsnRef.totalTaxCol, money(rep.totalTax) || 0],
    ['Invoice Total', 'AB', hsnRef.invoiceTotalCol, money(rep.invoiceTotal) || 0]
  ];

  reportableComponents.forEach(([label, txCol, hsnCol, cachedVal], idx) => {
    const r = 17 + idx;
    const row = ws.getRow(r);
    row.values = [
      label,
      {
        formula: `SUMIF(Transactions!$I$${txFirst}:$I$${txLast},"YES",Transactions!$${txCol}$${txFirst}:$${txCol}$${txLast})`,
        result: cachedVal
      },
      {
        formula: `B${r}-'${hsnRef.sheetName}'!$${hsnCol}$${hsnRef.totalRowIdx}`,
        result: 0
      }
    ];
    const fill = label === 'Invoice Total' || label === 'Total Tax' ? FILLS.TOTAL : null;
    styleDataRow(row, 3, [2, 3], fill);
    if (fill) {
      row.getCell(1).font = FONTS.TOTAL;
      row.getCell(2).font = FONTS.TOTAL;
      row.getCell(3).font = FONTS.TOTAL;
    }
  });

  // Section 3: Reconciliation Check (Source vs Reportable vs Excluded)
  ws.getRow(26).getCell(1).value = '3. Reconciliation Check (Source vs Reportable vs Excluded)';
  ws.getRow(26).getCell(1).font = FONTS.SECTION;

  const reconHeader = ws.getRow(27);
  reconHeader.values = [
    'Bucket / Check',
    'Taxable Value (₹)',
    'Computed Total Tax (₹)',
    'Invoice Total (₹)',
    'Source-Reported Tax (₹)'
  ];
  styleTableHeaderRow(reconHeader, 5);

  const sourceTotals = transactions.reduce(
    (acc, tx) => {
      acc.taxable = round2(acc.taxable + (money(tx.calculatedTax?.taxableValue) || 0));
      acc.compTax = round2(acc.compTax + (money(tx.calculatedTax?.totalTax) || 0));
      acc.invTotal = round2(acc.invTotal + (money(tx.calculatedTax?.invoiceTotal) || 0));
      acc.repTax = round2(acc.repTax + (tx.reportedTax ? money(tx.reportedTax.total) || 0 : 0));
      return acc;
    },
    { taxable: 0, compTax: 0, invTotal: 0, repTax: 0 }
  );

  const excludedTotals = transactions
    .filter((tx) => !isTransactionReportable(tx))
    .reduce(
      (acc, tx) => {
        acc.taxable = round2(acc.taxable + (money(tx.calculatedTax?.taxableValue) || 0));
        acc.compTax = round2(acc.compTax + (money(tx.calculatedTax?.totalTax) || 0));
        acc.invTotal = round2(acc.invTotal + (money(tx.calculatedTax?.invoiceTotal) || 0));
        acc.repTax = round2(acc.repTax + (tx.reportedTax ? money(tx.reportedTax.total) || 0 : 0));
        return acc;
      },
      { taxable: 0, compTax: 0, invTotal: 0, repTax: 0 }
    );

  const reportableReportedTax = transactions
    .filter(isTransactionReportable)
    .reduce(
      (acc, tx) => round2(acc + (tx.reportedTax ? money(tx.reportedTax.total) || 0 : 0)),
      0
    );

  const excRef = refs.excluded;
  const stateRef = refs.state;
  const rateRef = refs.taxRate;

  // Row 28: Source (All Rows)
  const rSrc = ws.getRow(28);
  rSrc.values = [
    'Source (All Rows)',
    { formula: `SUM(Transactions!$Q$${txFirst}:$Q$${txLast})`, result: sourceTotals.taxable },
    { formula: `SUM(Transactions!$AA$${txFirst}:$AA$${txLast})`, result: sourceTotals.compTax },
    { formula: `SUM(Transactions!$AB$${txFirst}:$AB$${txLast})`, result: sourceTotals.invTotal },
    { formula: `SUM(Transactions!$U$${txFirst}:$U$${txLast})`, result: sourceTotals.repTax }
  ];
  styleDataRow(rSrc, 5, [2, 3, 4, 5]);

  // Row 29: Reportable
  const rRep = ws.getRow(29);
  rRep.values = [
    'Reportable Rows',
    { formula: 'B17', result: money(rep.taxableValue) || 0 },
    { formula: 'B23', result: money(rep.totalTax) || 0 },
    { formula: 'B24', result: money(rep.invoiceTotal) || 0 },
    {
      formula: `SUMIF(Transactions!$I$${txFirst}:$I$${txLast},"YES",Transactions!$U$${txFirst}:$U$${txLast})`,
      result: reportableReportedTax
    }
  ];
  styleDataRow(rRep, 5, [2, 3, 4, 5]);

  // Row 30: Excluded (linked directly to Excluded sheet total row)
  const rExc = ws.getRow(30);
  rExc.values = [
    'Excluded (Cancelled / Duplicate / Error)',
    {
      formula: `'${excRef.sheetName}'!$${excRef.taxableCol}$${excRef.totalRowIdx}`,
      result: excludedTotals.taxable
    },
    {
      formula: `'${excRef.sheetName}'!$${excRef.compTaxCol}$${excRef.totalRowIdx}`,
      result: excludedTotals.compTax
    },
    {
      formula: `'${excRef.sheetName}'!$${excRef.invTotalCol}$${excRef.totalRowIdx}`,
      result: excludedTotals.invTotal
    },
    {
      formula: `'${excRef.sheetName}'!$${excRef.repTaxCol}$${excRef.totalRowIdx}`,
      result: excludedTotals.repTax
    }
  ];
  styleDataRow(rExc, 5, [2, 3, 4, 5]);

  // Row 31: Variance (Source - Reportable - Excluded)
  const rVar = ws.getRow(31);
  rVar.values = [
    'Variance (Source - Reportable - Excluded)',
    { formula: 'B28-B29-B30', result: 0 },
    { formula: 'C28-C29-C30', result: 0 },
    { formula: 'D28-D29-D30', result: 0 },
    { formula: 'E28-E29-E30', result: 0 }
  ];
  styleDataRow(rVar, 5, [2, 3, 4, 5], FILLS.TOTAL);

  // Row 32: State Summary Variance
  const rStateVar = ws.getRow(32);
  rStateVar.values = [
    'State Summary Variance (Reportable - State)',
    {
      formula: `B29-'${stateRef.sheetName}'!$${stateRef.taxableCol}$${stateRef.totalRowIdx}`,
      result: 0
    },
    {
      formula: `C29-'${stateRef.sheetName}'!$${stateRef.totalTaxCol}$${stateRef.totalRowIdx}`,
      result: 0
    },
    {
      formula: `D29-'${stateRef.sheetName}'!$${stateRef.invoiceTotalCol}$${stateRef.totalRowIdx}`,
      result: 0
    },
    null
  ];
  styleDataRow(rStateVar, 5, [2, 3, 4, 5]);

  // Row 33: Tax-Rate Summary Variance
  const rRateVar = ws.getRow(33);
  rRateVar.values = [
    'Tax-Rate Summary Variance (Reportable - Rate)',
    {
      formula: `B29-'${rateRef.sheetName}'!$${rateRef.taxableCol}$${rateRef.totalRowIdx}`,
      result: 0
    },
    {
      formula: `C29-'${rateRef.sheetName}'!$${rateRef.totalTaxCol}$${rateRef.totalRowIdx}`,
      result: 0
    },
    {
      formula: `D29-'${rateRef.sheetName}'!$${rateRef.invoiceTotalCol}$${rateRef.totalRowIdx}`,
      result: 0
    },
    null
  ];
  styleDataRow(rRateVar, 5, [2, 3, 4, 5]);

  // Row 34: Overall Reconciliation Status
  const rStatus = ws.getRow(34);
  rStatus.values = [
    'Reconciliation Status',
    {
      formula:
        'IF(AND(ABS(B31)<0.01,ABS(C31)<0.01,ABS(D31)<0.01,ABS(C17)<0.01,ABS(C23)<0.01,ABS(B32)<0.01,ABS(B33)<0.01),"RECONCILED","MISMATCH")',
      result: summaries.reconciliation?.isReconciled ? 'RECONCILED' : 'MISMATCH'
    }
  ];
  rStatus.getCell(1).font = FONTS.TOTAL;
  rStatus.getCell(2).font = FONTS.TOTAL;
  rStatus.getCell(1).fill = FILLS.TOTAL;
  rStatus.getCell(2).fill = FILLS.TOTAL;
  rStatus.getCell(1).border = THIN_BORDER;
  rStatus.getCell(2).border = THIN_BORDER;

  // Section 4: Export & Rules Metadata (Stage 4 reproducibility & audit trail)
  const meta = options.exportMetadata || {};
  ws.getRow(36).getCell(1).value = '4. Export & Rules Metadata';
  ws.getRow(36).getCell(1).font = FONTS.SECTION;

  const metaHeader = ws.getRow(37);
  metaHeader.values = ['Metadata Field', 'Value'];
  styleTableHeaderRow(metaHeader, 2);

  const metaRows = [
    ['Business', sanitizeSpreadsheetCell(meta.businessName || 'Stateless Session')],
    ['GSTIN', sanitizeSpreadsheetCell(meta.gstin || '—')],
    ['Period', sanitizeSpreadsheetCell(meta.period || periodLabel)],
    ['Run ID', meta.runId || '—'],
    ['Engine Version', meta.engineVersion || '1.0.0'],
    ['Rules Version', meta.rulesVersion || '2026.04.1'],
    ['Exported Timestamp', meta.exportedAt || new Date().toISOString()],
    ['Exported By', sanitizeSpreadsheetCell(meta.exportedBy || 'Stateless User')],
    ['Checksum (SHA-256)', meta.checksum || '—']
  ];

  metaRows.forEach(([label, val], idx) => {
    const row = ws.getRow(38 + idx);
    row.values = [label, val];
    row.getCell(1).font = FONTS.TOTAL;
    row.getCell(2).font = FONTS.BODY;
    row.getCell(1).border = THIN_BORDER;
    row.getCell(2).border = THIN_BORDER;
  });

  if (options.signing !== false) {
    const contentDigest = computeWorkbookContentDigest(ws.workbook);
    const sig = signDigestEd25519(
      `${meta.checksum || contentDigest}|${contentDigest}`,
      options.signingOptions
    );
    const sigRows = [
      ['Content Digest (SHA-256)', contentDigest],
      ['Signature Key ID', sig.keyId || '—'],
      ['Signature (Ed25519)', sig.signature || '—']
    ];
    sigRows.forEach(([label, val], idx) => {
      const row = ws.getRow(47 + idx);
      row.values = [label, val];
      row.getCell(1).font = FONTS.TOTAL;
      row.getCell(2).font = FONTS.BODY;
      row.getCell(1).border = THIN_BORDER;
      row.getCell(2).border = THIN_BORDER;
    });
  }

  ws.getColumn(1).width = 44;
  ws.getColumn(2).width = 66;
  ws.getColumn(3).width = 26;
  ws.getColumn(4).width = 22;
  ws.getColumn(5).width = 24;
}

/**
 * Builds an ExcelJS Workbook from a processed gst-engine batch result.
 */
export function buildExportWorkbook(batchResult, options = {}) {
  if (
    !batchResult ||
    !batchResult.ok ||
    !Array.isArray(batchResult.transactions) ||
    !batchResult.summaries
  ) {
    throw new Error('Cannot export to Excel: invalid or failed gst-engine batch result.');
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'GSTFlow';
  const createdAt = options.exportMetadata?.exportedAt
    ? new Date(options.exportMetadata.exportedAt)
    : new Date();
  workbook.created = createdAt;
  workbook.modified = createdAt;

  // Create Summary first so it stays Tab 1, then populate once data sheet coordinates exist
  const summarySheet = workbook.addWorksheet('Summary');

  const txRef = addTransactionsSheet(workbook, batchResult.transactions);

  const reportableRows = batchResult.transactions.filter(isTransactionReportable);
  const excludedRows = batchResult.transactions.filter((tx) => !isTransactionReportable(tx));

  // Group reportable rows into GSTR-1 preparation categories (only sheets with rows are created)
  const categoryBuckets = {
    B2B: reportableRows.filter((t) => t.classification?.gstCategory === 'B2B'),
    B2CS: reportableRows.filter((t) =>
      ['B2CS', 'B2CS_REFUND'].includes(t.classification?.gstCategory)
    ),
    B2CL: reportableRows.filter((t) => t.classification?.gstCategory === 'B2CL'),
    CDNR: reportableRows.filter((t) => t.classification?.gstCategory === 'CDNR'),
    CDNUR: reportableRows.filter((t) => t.classification?.gstCategory === 'CDNUR')
  };

  for (const [catName, catRows] of Object.entries(categoryBuckets)) {
    if (catRows.length > 0) {
      addCategorySheet(workbook, catName, catRows);
    }
  }

  const hsnRef = addSummaryBreakdownSheet(
    workbook,
    'HSN Summary',
    [
      'HSN',
      'GST Rate (%)',
      'Count',
      'Taxable Value',
      'IGST',
      'CGST',
      'SGST',
      'UTGST',
      'Cess',
      'Total Tax',
      'Invoice Total'
    ],
    batchResult.summaries.hsnSummary || [],
    (item) => [item.hsnCode || '', round2(Number(item.gstRate || 0))]
  );

  const stateRef = addSummaryBreakdownSheet(
    workbook,
    'State Summary',
    [
      'State Code',
      'Place of Supply',
      'Supply Type',
      'Count',
      'Taxable Value',
      'IGST',
      'CGST',
      'SGST',
      'UTGST',
      'Cess',
      'Total Tax',
      'Invoice Total'
    ],
    batchResult.summaries.stateSummary || [],
    (item) => [item.stateCode || '', item.stateName || '', item.supplyType || '']
  );

  const taxRateRef = addSummaryBreakdownSheet(
    workbook,
    'Tax-Rate Summary',
    [
      'GST Rate (%)',
      'Count',
      'Taxable Value',
      'IGST',
      'CGST',
      'SGST',
      'UTGST',
      'Cess',
      'Total Tax',
      'Invoice Total'
    ],
    batchResult.summaries.taxRateSummary || [],
    (item) => [round2(Number(item.gstRate || 0))]
  );

  addErrorsAndWarningsSheet(workbook, batchResult.transactions);
  const excludedRef = addExcludedSheet(workbook, excludedRows);

  const assumptions =
    Array.isArray(options.assumptions) && options.assumptions.length > 0
      ? options.assumptions
      : loadCaChecklistAssumptions(options.checklistPath);
  addAssumptionsSheet(workbook, assumptions);

  populateSummarySheet(
    summarySheet,
    batchResult,
    {
      transactions: txRef,
      hsn: hsnRef,
      state: stateRef,
      taxRate: taxRateRef,
      excluded: excludedRef
    },
    options
  );

  return workbook;
}

/**
 * Exports a processed gst-engine batch to an in-memory .xlsx Buffer.
 */
export async function exportBatchToBuffer(batchResult, options = {}) {
  const workbook = buildExportWorkbook(batchResult, options);
  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * Exports a processed gst-engine batch to an .xlsx file on disk.
 */
export async function exportBatchToFile(batchResult, outputPath, options = {}) {
  const workbook = buildExportWorkbook(batchResult, options);
  await workbook.xlsx.writeFile(outputPath);
  return {
    outputPath,
    sheetNames: workbook.worksheets.map((ws) => ws.name),
    reportableTotals: batchResult.summaries.reportableTotals
  };
}
