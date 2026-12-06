import {inflateRawSync} from 'node:zlib';

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const MAX_XLSX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_IMPORT_ROWS = 20000;

const HEADER_ALIASES = new Map([
  ['日期', 'date'],
  ['客户名称', 'customer'],
  ['客户', 'customer'],
  ['账户名称', 'accountName'],
  ['账户id', 'accountId'],
  ['账户ID', 'accountId'],
  ['代理商', 'agency'],
  ['变动账户', 'account'],
  ['方向', 'direction'],
  ['变动金额（元）', 'amount'],
  ['变动金额(元)', 'amount'],
  ['变动金额', 'amount'],
  ['绩效金额', 'performance'],
  ['充值金额', 'recharge'],
  ['返点系数', 'rebateRate'],
  ['类型', 'category'],
  ['业务分类', 'category'],
  ['备注', 'note'],
  ['客户返点', 'customerRebate'],
  ['是否未回款/充值', 'settlementNote'],
  ['是否未回款充值', 'settlementNote'],
]);

function stripZeroWidth(value) {
  return String(value ?? '').replace(ZERO_WIDTH_RE, '');
}

function cleanText(value, limit = 1800) {
  return stripZeroWidth(value).trim().slice(0, limit);
}

function normalizeHeader(raw) {
  const cleaned = stripZeroWidth(raw).replace(/\s+/g, '');
  return HEADER_ALIASES.get(cleaned) || HEADER_ALIASES.get(cleaned.toLowerCase()) || '';
}

function validIsoDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date;
}

function excelSerialToIso(serial) {
  const num = Number(serial);
  if (!Number.isFinite(num) || num < 20000 || num > 90000) return '';
  const utcMs = Date.UTC(1899, 11, 30) + Math.floor(num) * 86400000;
  const iso = new Date(utcMs).toISOString().slice(0, 10);
  return validIsoDate(iso) ? iso : '';
}

export function normalizeDateValue(raw) {
  const text = cleanText(raw, 40);
  if (!text) return '';
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(text)) {
    const [y, m, d] = text.split(/[-/.]/);
    const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    return validIsoDate(iso) ? iso : '';
  }
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    return excelSerialToIso(Number(text));
  }
  return '';
}

export function parseMoneyCents(raw) {
  const text = stripZeroWidth(raw).replace(/[,¥￥\s]/g, '').trim();
  if (!text) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const num = Number(text);
  if (!Number.isFinite(num) || Math.abs(num) > 10000000000) return null;
  return Math.round(num * 100);
}

function decodeTextBuffer(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const offset = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const slice = bytes.subarray(offset);
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(slice);
  } catch {
    return new TextDecoder('gb18030').decode(slice);
  }
}

export function parseCsvBuffer(buffer) {
  const text = decodeTextBuffer(buffer);
  const firstLineEnd = text.search(/\r?\n/);
  const headerSample = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  const delimiter = headerSample.includes('\t') && !headerSample.includes(',') ? '\t' : ',';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.some(cell => stripZeroWidth(cell).trim() !== ''));
}

function decodeXmlEntities(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function extractZipFiles(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 22) throw Object.assign(new Error('无效的 Excel (.xlsx) 文件'), {status: 400});
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  let eocd = -1;
  for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos--) {
    if (view.getUint32(pos, true) === 0x06054b50 && pos + 22 + view.getUint16(pos + 20, true) === bytes.length) {
      eocd = pos;
      break;
    }
  }
  if (eocd === -1) throw Object.assign(new Error('无法识别的 .xlsx 压缩结构'), {status: 400});

  const entryCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const cdSize = view.getUint32(eocd + 12, true);
  if (cdOffset + cdSize > eocd) throw Object.assign(new Error('.xlsx 目录区损坏'), {status: 400});

  const files = new Map();
  let at = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (at + 46 > eocd || view.getUint32(at, true) !== 0x02014b50) {
      throw Object.assign(new Error('.xlsx 文件条目无效'), {status: 400});
    }
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const uncompressedSize = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;

    if (flags & 1) throw Object.assign(new Error('不支持加密的 .xlsx 文件，请先取消密码保护'), {status: 400});
    if (uncompressedSize > MAX_XLSX_ENTRY_BYTES || compressedSize > MAX_XLSX_ENTRY_BYTES) {
      throw Object.assign(new Error('.xlsx 单个工作表过大'), {status: 413});
    }
    if (name.endsWith('/')) continue;
    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw Object.assign(new Error('.xlsx 数据头损坏'), {status: 400});
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > cdOffset) throw Object.assign(new Error('.xlsx 数据越界'), {status: 400});

    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    files.set(name, () => {
      if (method === 0) return compressed;
      if (method === 8) return new Uint8Array(inflateRawSync(compressed, {maxOutputLength: MAX_XLSX_ENTRY_BYTES}));
      throw Object.assign(new Error(`不支持的 .xlsx 压缩方式 (${method})`), {status: 400});
    });
  }
  return files;
}

function parseXmlAttributes(attrText) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = re.exec(attrText))) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function colRefToIndex(ref) {
  const letters = String(ref || '').match(/^[A-Za-z]+/)?.[0]?.toUpperCase() || '';
  if (!letters) return -1;
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseSharedStrings(xml) {
  const strings = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let siMatch;
  while ((siMatch = siRe.exec(xml))) {
    let text = '';
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch;
    while ((tMatch = tRe.exec(siMatch[1]))) {
      text += decodeXmlEntities(tMatch[1]);
    }
    strings.push(text);
  }
  return strings;
}

function resolveAllSheetPaths(files) {
  const utf8 = new TextDecoder('utf-8');
  const readText = name => files.has(name) ? utf8.decode(files.get(name)()) : '';
  const workbookXml = readText('xl/workbook.xml');
  const relsXml = readText('xl/_rels/workbook.xml.rels');
  const relMap = new Map();
  if (relsXml) {
    const relRe = /<Relationship\b([^>]*)/g;
    let m;
    while ((m = relRe.exec(relsXml))) {
      const attrs = parseXmlAttributes(m[1]);
      if (attrs.Id && attrs.Target) {
        const cleanTarget = attrs.Target.replace(/^\/+/, '');
        const candidate = cleanTarget.startsWith('xl/') ? cleanTarget : 'xl/' + cleanTarget;
        if (files.has(candidate)) relMap.set(attrs.Id, candidate);
      }
    }
  }
  const sheets = [];
  if (workbookXml) {
    const sheetRe = /<sheet\b([^>]*)/g;
    let sm;
    while ((sm = sheetRe.exec(workbookXml))) {
      const attrs = parseXmlAttributes(sm[1]);
      const rid = attrs['r:id'] || '';
      const path = relMap.get(rid);
      if (path) sheets.push({name: attrs.name || path, path});
    }
  }
  if (!sheets.length) {
    const paths = [...files.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)).sort();
    for (const path of paths) sheets.push({name: path, path});
  }
  if (!sheets.length) throw Object.assign(new Error('.xlsx 中未找到工作表'), {status: 400});
  return sheets;
}

function parseSheetXmlRows(sheetXml, sharedStrings, {withRowNumbers = false} = {}) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch;
  let seq = 0;
  while ((rowMatch = rowRe.exec(sheetXml))) {
    seq += 1;
    const rowAttrs = parseXmlAttributes(rowMatch[1] || '');
    const rowNum = Number(rowAttrs.r) || seq;
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[2]))) {
      const attrs = parseXmlAttributes(cellMatch[1]);
      const inner = cellMatch[2] || '';
      const colIdx = attrs.r ? colRefToIndex(attrs.r) : cells.length;
      if (colIdx < 0 || colIdx > 200) continue;
      while (cells.length < colIdx) cells.push('');

      let value = '';
      if (attrs.t === 's') {
        const idx = Number(inner.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '');
        value = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
      } else if (attrs.t === 'inlineStr') {
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(inner))) value += decodeXmlEntities(tm[1]);
      } else {
        const vText = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
        value = vText !== undefined ? decodeXmlEntities(vText) : '';
      }
      cells[colIdx] = value;
    }
    if (cells.some(c => stripZeroWidth(c).trim() !== '')) {
      rows.push(withRowNumbers ? {rowNum, cells} : cells);
    }
  }
  return rows;
}

export function parseXlsxSheets(buffer) {
  const files = extractZipFiles(buffer);
  const utf8 = new TextDecoder('utf-8');
  const sharedStrings = files.has('xl/sharedStrings.xml')
    ? parseSharedStrings(utf8.decode(files.get('xl/sharedStrings.xml')()))
    : [];
  return resolveAllSheetPaths(files).map(({name, path}) => ({
    name,
    rows: parseSheetXmlRows(utf8.decode(files.get(path)()), sharedStrings, {withRowNumbers: true}),
  }));
}

export function parseXlsxBuffer(buffer) {
  const sheets = parseXlsxSheets(buffer);
  return (sheets[0]?.rows || []).map(r => r.cells);
}

function isCrossDayText(text) {
  const t = cleanText(text, 200);
  if (!t) return false;
  return /\d{3,4}\s*(?:打款|充值|到账|提现|退款|服务费)/.test(t) || /^\d{1,2}\/\d{1,2}\s*(?:打款|充值|到账|提现)?$/.test(t);
}

function isPlaceholderRow(raw) {
  const hasAnyMoney = raw.amountCents !== null || raw.performanceCents !== null || raw.rechargeCents !== null;
  const hasExplicitFlag = raw.settlementNote === '是' || raw.settlementNote === '否' || isCrossDayText(raw.settlementNote);
  return !hasAnyMoney && !raw.account && !hasExplicitFlag;
}

function hasValidInflow(group) {
  return group.some(r =>
    (r.direction === '+' && (r.amountCents !== null && r.amountCents > 0)) ||
    (r.category === '客户回款' && (r.amountCents !== null || r.performanceCents !== null || r.rechargeCents !== null)) ||
    (r.category === '备款' && r.direction === '+' && r.amountCents !== null && r.amountCents > 0),
  );
}

function hasValidOutflow(group) {
  return group.some(r =>
    (r.direction === '-' && r.amountCents !== null) ||
    (r.category === '投放消耗' && (r.amountCents !== null || r.performanceCents !== null || r.rechargeCents !== null)),
  );
}

export function parseFinanceSpreadsheet({buffer, format, filename = ''}) {
  const ext = (format || filename.split('.').pop() || '').toLowerCase();
  if (!['csv', 'xlsx'].includes(ext)) {
    throw Object.assign(new Error('仅支持 .csv 或 .xlsx 文件导入'), {status: 400});
  }
  const table = ext === 'xlsx' ? parseXlsxBuffer(buffer) : parseCsvBuffer(buffer);
  if (table.length < 2) {
    throw Object.assign(new Error('表格内容为空或缺少数据行'), {status: 400});
  }
  if (table.length - 1 > MAX_IMPORT_ROWS) {
    throw Object.assign(new Error(`单次最多导入 ${MAX_IMPORT_ROWS} 行数据`), {status: 413});
  }

  const headerRow = table[0];
  const colMap = new Map();
  headerRow.forEach((cell, idx) => {
    const key = normalizeHeader(cell);
    if (key && !colMap.has(key)) colMap.set(key, idx);
  });
  if (!colMap.has('date') || !colMap.has('customer')) {
    throw Object.assign(new Error('表头缺少必要列（需包含“日期”和“客户名称”）'), {status: 400});
  }

  const getCell = (row, key) => {
    const idx = colMap.get(key);
    return idx === undefined ? '' : row[idx] ?? '';
  };

  const parsedRows = [];
  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    const excelRowNum = i + 1;
    const date = normalizeDateValue(getCell(cells, 'date'));
    if (!date) continue;

    const rawAmountStr = cleanText(getCell(cells, 'amount'), 60);
    const rawPerfStr = cleanText(getCell(cells, 'performance'), 60);
    const rawRechStr = cleanText(getCell(cells, 'recharge'), 60);
    const rawAgency = cleanText(getCell(cells, 'agency'), 60);
    const agency = rawAgency === '、' ? '' : rawAgency;
    const rawDir = cleanText(getCell(cells, 'direction'), 4);
    const direction = ['+', '-'].includes(rawDir) ? rawDir : '';

    let category = cleanText(getCell(cells, 'category'), 60);
    let note = cleanText(getCell(cells, 'note'), 1800);
    if (/缺对应/.test(category)) {
      note = note ? `${category}；${note}` : category;
      category = '';
    }

    parsedRows.push({
      rowNum: excelRowNum,
      date,
      customer: cleanText(getCell(cells, 'customer'), 160),
      accountName: cleanText(getCell(cells, 'accountName'), 160),
      accountId: cleanText(getCell(cells, 'accountId'), 80),
      agency,
      account: cleanText(getCell(cells, 'account'), 100),
      direction,
      amountCents: parseMoneyCents(rawAmountStr),
      performanceCents: parseMoneyCents(rawPerfStr),
      rechargeCents: parseMoneyCents(rawRechStr),
      rebateRate: cleanText(getCell(cells, 'rebateRate'), 40),
      category,
      note,
      customerRebate: cleanText(getCell(cells, 'customerRebate'), 60),
      settlementNote: cleanText(getCell(cells, 'settlementNote'), 120),
      rawAmountStr,
      rawPerfStr,
      rawRechStr,
    });
  }

  // Group by date + customer for same-day pairing analysis
  const groups = new Map();
  for (const row of parsedRows) {
    const key = `${row.date}\u0000${row.customer}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(row);
  }

  // Carry over warning notes from placeholder rows onto active siblings
  for (const group of groups.values()) {
    const warningHints = group
      .filter(r => isPlaceholderRow(r) && /缺对应/.test(r.note))
      .map(r => r.note);
    if (warningHints.length) {
      const hintText = [...new Set(warningHints)].join('；');
      for (const r of group) {
        if (!isPlaceholderRow(r) && !r.note.includes(hintText)) {
          r.note = r.note ? `${r.note}；${hintText}` : hintText;
        }
      }
    }
  }

  let placeholderSkipped = 0;
  let unpaidCount = 0;
  let unchargedCount = 0;
  let crossDayCount = 0;
  const entries = [];

  for (const row of parsedRows) {
    if (isPlaceholderRow(row)) {
      placeholderSkipped++;
      continue;
    }

    const group = groups.get(`${row.date}\u0000${row.customer}`) || [row];
    let settlementStatus = '';

    if (row.settlementNote === '否') {
      settlementStatus = '';
    } else if (row.settlementNote === '是') {
      settlementStatus = (row.direction === '-' || row.category === '投放消耗' || row.category === '未提现')
        ? '未回款'
        : '未充值';
    } else if (isCrossDayText(row.settlementNote) || /\d{4}\s*(?:到账|充值|打款)/.test(row.note)) {
      settlementStatus = '跨日已核销';
    } else if (row.category === '未提现') {
      settlementStatus = '未回款';
    } else if (row.category === '投放消耗' && !/退款充值/.test(row.note)) {
      if (!hasValidInflow(group)) settlementStatus = '未回款';
    } else if (row.category === '客户回款' && !/退款/.test(row.note)) {
      if (!hasValidOutflow(group)) settlementStatus = '未充值';
    }

    if (settlementStatus === '未回款') unpaidCount++;
    else if (settlementStatus === '未充值') unchargedCount++;
    else if (settlementStatus === '跨日已核销') crossDayCount++;

    entries.push({
      date: row.date,
      customer: row.customer,
      accountName: row.accountName,
      accountId: row.accountId,
      agency: row.agency,
      account: row.account,
      direction: row.direction,
      amountCents: row.amountCents,
      performanceCents: row.performanceCents,
      rechargeCents: row.rechargeCents,
      rebateRate: row.rebateRate,
      category: row.category,
      type: row.category,
      note: row.note,
      customerRebate: row.customerRebate,
      settlementStatus,
      source: {
        row: row.rowNum,
        date: row.date,
        customer: row.customer,
        accountName: row.accountName,
        accountId: row.accountId,
        agency: row.agency,
        account: row.account,
        direction: row.direction,
        amount: row.rawAmountStr,
        performance: row.rawPerfStr,
        recharge: row.rawRechStr,
        rebate: row.rebateRate,
        category: row.category,
        note: row.note,
        customerRebate: row.customerRebate,
      },
    });
  }

  return {
    entries,
    summary: {
      totalRawRows: parsedRows.length,
      placeholderSkipped,
      importableCount: entries.length,
      unpaidCount,
      unchargedCount,
      crossDayCount,
    },
  };
}
