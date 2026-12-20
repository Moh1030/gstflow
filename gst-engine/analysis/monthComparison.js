import { round2 } from '../rules/taxRulesConfig.js';
import { getStateInfo } from '../rules/stateCodes.js';

function isReportableTx(tx) {
  const cat = tx?.classification?.gstCategory;
  const calc = tx?.calculatedTax;
  return (
    tx?.validation?.status !== 'ERROR' &&
    cat !== 'CANCELLED' &&
    cat !== 'NEEDS_REVIEW' &&
    Boolean(calc && calc.totalTax !== null && calc.taxableValue !== null)
  );
}

function calcDelta(prevVal, currVal) {
  const prev = round2(prevVal || 0);
  const curr = round2(currVal || 0);
  const delta = round2(curr - prev);
  const deltaPercent =
    prev === 0 ? (curr === 0 ? 0 : null) : round2((delta / Math.abs(prev)) * 100);
  return { previous: prev, current: curr, delta, deltaPercent };
}

function summarizeReportableBucket(txs) {
  let taxableValue = 0;
  let totalTax = 0;
  let igst = 0;
  let cgst = 0;
  let sgst = 0;
  let utgst = 0;
  let cess = 0;
  let invoiceTotal = 0;
  let grossSalesTaxable = 0;
  let creditNoteAmount = 0;
  let creditNoteTax = 0;
  let saleCount = 0;
  let creditNoteCount = 0;

  for (const tx of txs) {
    const calc = tx.calculatedTax || {};
    const tv = Number(calc.taxableValue || 0);
    const tt = Number(calc.totalTax || 0);

    taxableValue = round2(taxableValue + tv);
    totalTax = round2(totalTax + tt);
    igst = round2(igst + Number(calc.igst || 0));
    cgst = round2(cgst + Number(calc.cgst || 0));
    sgst = round2(sgst + Number(calc.sgst || 0));
    utgst = round2(utgst + Number(calc.utgst || 0));
    cess = round2(cess + Number(calc.cess || 0));
    invoiceTotal = round2(invoiceTotal + Number(calc.invoiceTotal || 0));

    if (tx.transactionType === 'CREDIT_NOTE') {
      creditNoteCount += 1;
      creditNoteAmount = round2(creditNoteAmount + Math.abs(tv));
      creditNoteTax = round2(creditNoteTax + Math.abs(tt));
    } else if (tx.transactionType === 'SALE') {
      saleCount += 1;
      if (tv > 0) {
        grossSalesTaxable = round2(grossSalesTaxable + tv);
      }
    }
  }

  return {
    count: txs.length,
    saleCount,
    creditNoteCount,
    taxableValue,
    totalTax,
    igst,
    cgst,
    sgst,
    utgst,
    cess,
    invoiceTotal,
    grossSalesTaxable,
    creditNoteAmount,
    creditNoteTax
  };
}

function buildTopContributors(prevTxs, currTxs, topN = 5) {
  const skuMap = new Map();
  const invMap = new Map();

  const ingest = (txs, side) => {
    for (const tx of txs) {
      const calc = tx.calculatedTax || {};
      const tv = Number(calc.taxableValue || 0);
      const tt = Number(calc.totalTax || 0);

      const rawSku = String(tx.sku || '').trim();
      const skuKey = rawSku ? rawSku.toUpperCase() : `HSN:${tx.hsnCode || 'UNSPECIFIED'}`;
      if (!skuMap.has(skuKey)) {
        skuMap.set(skuKey, {
          sku: rawSku || null,
          key: skuKey,
          hsnCode: tx.hsnCode || null,
          previousTaxable: 0,
          currentTaxable: 0,
          previousTax: 0,
          currentTax: 0
        });
      }
      const skuEntry = skuMap.get(skuKey);
      if (side === 'prev') {
        skuEntry.previousTaxable = round2(skuEntry.previousTaxable + tv);
        skuEntry.previousTax = round2(skuEntry.previousTax + tt);
      } else {
        skuEntry.currentTaxable = round2(skuEntry.currentTaxable + tv);
        skuEntry.currentTax = round2(skuEntry.currentTax + tt);
      }

      const invKey = `${side}|${String(tx.invoiceNumber || tx.rowIndex)}|${tx.transactionType}|${tx.rowIndex}`;
      invMap.set(invKey, {
        invoiceNumber: tx.invoiceNumber || `ROW-${tx.rowIndex}`,
        transactionType: tx.transactionType,
        gstCategory: tx.classification?.gstCategory || null,
        sku: rawSku || null,
        hsnCode: tx.hsnCode || null,
        side,
        taxableValue: round2(tv),
        totalTax: round2(tt),
        contributionImpact: side === 'curr' ? round2(tv) : round2(-tv)
      });
    }
  };

  ingest(prevTxs, 'prev');
  ingest(currTxs, 'curr');

  const topContributingSkus = Array.from(skuMap.values())
    .map((s) => ({
      sku: s.sku,
      key: s.key,
      hsnCode: s.hsnCode,
      previousTaxable: s.previousTaxable,
      currentTaxable: s.currentTaxable,
      deltaTaxable: round2(s.currentTaxable - s.previousTaxable),
      previousTax: s.previousTax,
      currentTax: s.currentTax,
      deltaTax: round2(s.currentTax - s.previousTax)
    }))
    .filter((s) => s.deltaTaxable !== 0 || s.deltaTax !== 0)
    .sort((a, b) => Math.abs(b.deltaTaxable) - Math.abs(a.deltaTaxable))
    .slice(0, topN);

  const topContributingInvoices = Array.from(invMap.values())
    .sort((a, b) => Math.abs(b.taxableValue) - Math.abs(a.taxableValue))
    .slice(0, topN);

  return { topContributingSkus, topContributingInvoices };
}

function compareDimension(prevTxs, currTxs, keyFn, metaFn) {
  const buckets = new Map();

  const ensureBucket = (tx) => {
    const key = keyFn(tx);
    if (!buckets.has(key)) {
      buckets.set(key, {
        key,
        ...metaFn(tx),
        prev: [],
        curr: []
      });
    }
    return buckets.get(key);
  };

  for (const tx of prevTxs) ensureBucket(tx).prev.push(tx);
  for (const tx of currTxs) ensureBucket(tx).curr.push(tx);

  return Array.from(buckets.values())
    .map((b) => {
      const prevSum = summarizeReportableBucket(b.prev);
      const currSum = summarizeReportableBucket(b.curr);
      const contributors = buildTopContributors(b.prev, b.curr, 5);
      return {
        key: b.key,
        label: b.label,
        meta: b.meta || {},
        previous: prevSum,
        current: currSum,
        deltas: {
          taxableValue: calcDelta(prevSum.taxableValue, currSum.taxableValue),
          totalTax: calcDelta(prevSum.totalTax, currSum.totalTax),
          creditNoteAmount: calcDelta(prevSum.creditNoteAmount, currSum.creditNoteAmount),
          count: currSum.count - prevSum.count
        },
        topContributingInvoices: contributors.topContributingInvoices,
        topContributingSkus: contributors.topContributingSkus
      };
    })
    .sort(
      (a, b) =>
        Math.abs(b.deltas.taxableValue.delta) - Math.abs(a.deltas.taxableValue.delta)
    );
}

/**
 * Deterministic month-over-month GST comparison (zero AI/LLM).
 * Compares taxable value, total tax, credit notes/returns across category, state, and tax rate,
 * along with top contributing invoices and SKUs for each change.
 */
export function compareMonthlyPeriods({
  previousPeriod = 'previous',
  previousTransactions = [],
  currentPeriod = 'current',
  currentTransactions = []
}) {
  const prevRep = (previousTransactions || []).filter(isReportableTx);
  const currRep = (currentTransactions || []).filter(isReportableTx);

  const prevOverall = summarizeReportableBucket(prevRep);
  const currOverall = summarizeReportableBucket(currRep);

  const overall = {
    taxableValue: calcDelta(prevOverall.taxableValue, currOverall.taxableValue),
    grossSalesTaxable: calcDelta(prevOverall.grossSalesTaxable, currOverall.grossSalesTaxable),
    creditNoteAmount: calcDelta(prevOverall.creditNoteAmount, currOverall.creditNoteAmount),
    creditNoteTax: calcDelta(prevOverall.creditNoteTax, currOverall.creditNoteTax),
    totalTax: calcDelta(prevOverall.totalTax, currOverall.totalTax),
    igst: calcDelta(prevOverall.igst, currOverall.igst),
    cgst: calcDelta(prevOverall.cgst, currOverall.cgst),
    sgst: calcDelta(prevOverall.sgst, currOverall.sgst),
    utgst: calcDelta(prevOverall.utgst, currOverall.utgst),
    cess: calcDelta(prevOverall.cess, currOverall.cess),
    invoiceTotal: calcDelta(prevOverall.invoiceTotal, currOverall.invoiceTotal),
    reportableCount: calcDelta(prevOverall.count, currOverall.count)
  };

  const overallContributors = buildTopContributors(prevRep, currRep, 5);

  const byCategory = compareDimension(
    prevRep,
    currRep,
    (tx) => tx.classification?.gstCategory || 'OTHER',
    (tx) => ({ label: tx.classification?.gstCategory || 'OTHER' })
  );

  const byState = compareDimension(
    prevRep,
    currRep,
    (tx) => tx.placeOfSupplyCode || 'UNKNOWN',
    (tx) => {
      const info = getStateInfo(tx.placeOfSupplyCode);
      const code = tx.placeOfSupplyCode || '??';
      return {
        label: info ? `${info.name} (${code})` : `State ${code}`,
        meta: { stateCode: code, stateName: info?.name || 'Unknown' }
      };
    }
  );

  const byTaxRate = compareDimension(
    prevRep,
    currRep,
    (tx) => String(round2(Number(tx.gstRate || 0))),
    (tx) => {
      const rate = round2(Number(tx.gstRate || 0));
      return { label: `${rate}%`, meta: { gstRate: rate } };
    }
  );

  return {
    previousPeriod,
    currentPeriod,
    overall,
    topContributingInvoices: overallContributors.topContributingInvoices,
    topContributingSkus: overallContributors.topContributingSkus,
    byCategory,
    byState,
    byTaxRate
  };
}
