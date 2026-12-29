'use strict';
/**
 * Ingestion Agent: validates and normalises raw catalog rows from JSON
 * ({ products: [...] }) or CSV ({ csv: "..." }).
 * Malformed rows are rejected WITH REASONS (never a crash) — fault tolerance
 * is a feature the orchestrator trace makes visible. CSV rows go through
 * exactly the same validation as JSON rows.
 *
 * CSV format: header row required. Required columns: sku, price, cost,
 * shipping. Optional: name, compareAt (also compare_at), cpa. Unknown
 * columns are ignored. Quoted fields (commas, escaped "" quotes, embedded
 * newlines), CRLF and a UTF-8 BOM are supported. Lines starting with '#'
 * before/between records are treated as comments (the synthetic demo CSV
 * uses one to label itself); a comment mentioning SYNTHETIC is surfaced as
 * the data notice so downstream output keeps the label.
 */

const REQUIRED_COLUMNS = ['sku', 'price', 'cost', 'shipping'];
const KNOWN_COLUMNS = ['sku', 'name', 'price', 'compareat', 'cost', 'shipping', 'cpa'];

/** Shared validation/normalisation for one row, whatever its source format. */
function validateRow(row) {
  const problems = [];
  if (!row || typeof row !== 'object') problems.push('row is not an object');
  else {
    if (!row.sku || !String(row.sku).trim()) problems.push('missing sku');
    if (!(row.price > 0)) problems.push('price must be > 0');
    if (!(row.cost >= 0)) problems.push('cost must be >= 0');
    if (!(row.shipping >= 0)) problems.push('shipping must be >= 0');
    if (row.compareAt != null && !(row.compareAt >= 0)) problems.push('compareAt must be >= 0');
    if (row.cpa != null && !(row.cpa >= 0)) problems.push('cpa must be >= 0');
  }
  if (problems.length) return { problems, product: null };
  return {
    problems,
    product: {
      sku: String(row.sku).trim(),
      name: String(row.name || row.sku).trim(),
      price: Number(row.price),
      compareAt: row.compareAt != null ? Number(row.compareAt) : null,
      cost: Number(row.cost),
      shipping: Number(row.shipping),
      cpa: row.cpa != null ? Number(row.cpa) : null,
    },
  };
}

/** Parse a CSV number cell: '' -> null, '€39.99'/'39,99' -> 39.99, junk -> NaN. */
function parseNumberCell(cell) {
  const s = String(cell).trim().replace(/^[€$£]\s*/, '');
  if (s === '') return null;
  const normalised = /^-?\d+,\d+$/.test(s) ? s.replace(',', '.') : s;
  return Number(normalised);
}

/**
 * Minimal RFC-4180-style CSV scanner (zero dependencies).
 * Returns { records: [{ line, fields }], comments: [string],
 *           errors: [{ line, problems }] } where line is the 1-based
 * physical line where the record starts.
 */
function scanCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const records = [];
  const comments = [];
  const errors = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let fieldQuoted = false;
  let recordHasContent = false;
  let line = 1;
  let recordLine = 1;
  let atRecordStart = true;

  const endField = () => { fields.push(fieldQuoted ? field : field.trim()); field = ''; fieldQuoted = false; };
  const endRecord = () => {
    endField();
    if (recordHasContent || fields.some((f) => f !== '')) records.push({ line: recordLine, fields });
    fields = []; recordHasContent = false; atRecordStart = true;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }
    // Comment line: '#' as the very first character of a record.
    if (atRecordStart && fields.length === 0 && field === '' && ch === '#') {
      let comment = '';
      while (i < src.length && src[i] !== '\n') { comment += src[i]; i++; }
      comments.push(comment.replace(/^#\s*/, '').trim());
      line++; recordLine = line;
      continue;
    }
    if (ch === '"' && field === '') { inQuotes = true; fieldQuoted = true; recordHasContent = true; atRecordStart = false; }
    else if (ch === ',') { endField(); recordHasContent = true; atRecordStart = false; }
    else if (ch === '\r') {
      if (src[i + 1] !== '\n') { endRecord(); line++; recordLine = line; }
    }
    else if (ch === '\n') { endRecord(); line++; recordLine = line; }
    else { field += ch; if (ch.trim() !== '') recordHasContent = true; atRecordStart = false; }
  }
  if (inQuotes) {
    errors.push({ line: recordLine, problems: ['unterminated quoted field'] });
  } else if (recordHasContent || field !== '' || fields.length) {
    endRecord();
  }
  return { records, comments, errors };
}

/**
 * Parse CSV text into raw row objects plus structural rejections.
 * Structural problems (wrong column count, missing header, unterminated
 * quote) become rejected entries with reasons; value problems are left to
 * the shared validateRow so CSV and JSON are judged identically.
 */
function parseCsv(text) {
  const { records, comments, errors } = scanCsv(text);
  const rejected = errors.map((e) => ({ index: null, line: e.line, sku: null, problems: e.problems }));
  const notice = comments.find((c) => /synthetic/i.test(c)) || null;
  if (!records.length) {
    rejected.push({ index: null, line: 1, sku: null, problems: ['CSV has no header row'] });
    return { rows: [], rejected, notice };
  }
  const header = records[0].fields.map((h) => h.trim().toLowerCase().replace(/[\s_-]+/g, ''));
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) {
    rejected.push({
      index: null, line: records[0].line, sku: null,
      problems: missing.map((c) => `missing required column: ${c}`),
    });
    return { rows: [], rejected, notice };
  }
  const rows = [];
  records.slice(1).forEach((rec, i) => {
    if (rec.fields.length !== header.length) {
      rejected.push({
        index: i, line: rec.line, sku: rec.fields[0] || null,
        problems: [`expected ${header.length} columns, got ${rec.fields.length}`],
      });
      return;
    }
    const cell = {};
    header.forEach((h, j) => { if (KNOWN_COLUMNS.includes(h)) cell[h] = rec.fields[j]; });
    rows.push({
      index: i,
      line: rec.line,
      row: {
        sku: cell.sku,
        name: cell.name,
        price: parseNumberCell(cell.price),
        compareAt: cell.compareat === undefined ? null : parseNumberCell(cell.compareat),
        cost: parseNumberCell(cell.cost),
        shipping: parseNumberCell(cell.shipping),
        cpa: cell.cpa === undefined ? null : parseNumberCell(cell.cpa),
      },
    });
  });
  return { rows, rejected, notice };
}

function run(input) {
  const isCsv = !!(input && typeof input.csv === 'string');
  let entries; // [{ index, line?, row }]
  let structuralRejected = [];
  let notice = (input && input._notice) || null;
  let received;

  if (isCsv) {
    const parsed = parseCsv(input.csv);
    entries = parsed.rows;
    structuralRejected = parsed.rejected;
    if (parsed.notice) notice = parsed.notice;
    // Data rows received = parsed rows + structurally rejected data rows
    // (header-level rejections have index null and are not data rows).
    received = entries.length + structuralRejected.filter((r) => r.index != null).length;
  } else {
    const rows = Array.isArray(input && input.products) ? input.products : [];
    entries = rows.map((row, i) => ({ index: i, row }));
    received = rows.length;
  }

  const products = [];
  const rejected = [...structuralRejected];
  for (const entry of entries) {
    const { problems, product } = validateRow(entry.row);
    if (problems.length) {
      const rejection = {
        index: entry.index,
        sku: entry.row && entry.row.sku ? String(entry.row.sku) : null,
        problems,
      };
      if (entry.line != null) rejection.line = entry.line;
      rejected.push(rejection);
    } else {
      products.push(product);
    }
  }
  rejected.sort((a, b) => (a.line ?? a.index ?? 0) - (b.line ?? b.index ?? 0));

  return {
    products,
    rejected,
    notice,
    summary: {
      format: isCsv ? 'csv' : 'json',
      received,
      accepted: products.length,
      rejected: rejected.length,
    },
  };
}

module.exports = { name: 'ingestion', run, parseCsv, scanCsv };
