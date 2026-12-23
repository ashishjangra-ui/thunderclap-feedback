// Small Excel (.xlsx) writer: one sheet, bold frozen header with filters, wrapped text, dates, links and pictures.
// Text cells are written as plain strings, so a comment starting with "=" can never run as a formula.

const enc = new TextEncoder();
const xml = (s) => String(s)
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const colName = (i) => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** Excel stores dates as days since 1899-12-30, with no time zone: use the viewer's local time. */
const serial = (ts) => (ts - new Date(ts).getTimezoneOffset() * 60000) / 86400000 + 25569;

let crcTable;
function crc32(bytes) {
  crcTable ||= Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Zip without compression (an .xlsx is a zip of XML files). */
function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const n = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, crc = crc32(data);
    const common = (v, at) => {
      v.setUint16(at, 20, true); v.setUint16(at + 2, 0x0800, true); v.setUint16(at + 4, 0, true);
      v.setUint16(at + 6, 0, true); v.setUint16(at + 8, 0x21, true);
      v.setUint32(at + 10, crc, true); v.setUint32(at + 14, data.length, true); v.setUint32(at + 18, data.length, true);
      v.setUint16(at + 22, n.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); common(local, 4);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); common(cen, 6);
    cen.setUint32(42, offset, true);
    parts.push(local, n, data);
    central.push(cen, n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const PAD = 4;       // px around a picture
const EMU = 9525;    // Excel's drawing units per px

/** Row height in points: fits the tallest picture and roughly fits the text (Excel's limit is 409). */
function rowHeight(row, columns) {
  const pics = row.filter((v, c) => v && columns[c].type === 'image');
  if (!pics.length) return null; // Excel sizes text-only rows itself
  const lines = Math.max(...row.map((v, c) => (typeof v === 'string'
    ? v.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / (columns[c].width * 0.95))), 0) : 1)));
  return Math.min(409, Math.max((Math.max(...pics.map((p) => p.h)) + PAD * 2) * 0.75, lines * 15));
}

/**
 * columns: [{ title, width, type?: 'date' | 'link' | 'image' }]; rows: arrays of values in column order.
 * Link cells are { text, url }. Image cells are { jpeg: Uint8Array, w, h, alt } with the size to show in px.
 */
export function makeXlsx({ sheet, columns, rows }) {
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS = 'http://schemas.openxmlformats.org';
  const links = [];
  const pics = [];
  const text = (ref, v, style) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(String(v).slice(0, 32000))}</t></is></c>`;
  const cell = (v, c, r) => {
    const ref = colName(c) + r;
    if (v === null || v === undefined || v === '') return '';
    if (columns[c].type === 'date') return `<c r="${ref}" s="3"><v>${serial(v)}</v></c>`;
    if (columns[c].type === 'image') { pics.push({ ...v, c, r: r - 1 }); return ''; }
    if (columns[c].type === 'link') { links.push([ref, v.url]); return text(ref, v.text, 4); }
    if (typeof v === 'number') return `<c r="${ref}" s="2"><v>${v}</v></c>`;
    return text(ref, v, 2);
  };
  const body = rows.map((row, i) => [row, i, rowHeight(row, columns)]).map(([row, i, ht]) => `<row r="${i + 2}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${row.map((v, c) => cell(v, c, i + 2)).join('')}</row>`).join('');
  const last = `${colName(columns.length - 1)}${rows.length + 1}`;
  const name = sheet.replace(/[[\]*?/\\:]/g, ' ').trim().replace(/^'+|'+$/g, '').slice(0, 31) || 'Comments';
  // Anchored inside one cell and sized with it, so pictures follow their row when it's sorted or filtered.
  const anchor = (p, i) => `<xdr:twoCellAnchor editAs="twoCell"><xdr:from><xdr:col>${p.c}</xdr:col><xdr:colOff>${PAD * EMU}</xdr:colOff><xdr:row>${p.r}</xdr:row><xdr:rowOff>${PAD * EMU}</xdr:rowOff></xdr:from><xdr:to><xdr:col>${p.c}</xdr:col><xdr:colOff>${(PAD + p.w) * EMU}</xdr:colOff><xdr:row>${p.r}</xdr:row><xdr:rowOff>${(PAD + p.h) * EMU}</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="Picture ${i + 1}" descr="${xml(p.alt || '')}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${p.w * EMU}" cy="${p.h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
  const sheetRels = [
    ...links.map(([, url], i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/hyperlink" Target="${xml(url)}" TargetMode="External"/>`),
    ...(pics.length ? [`<Relationship Id="rIdPics" Type="${NS}/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>`] : []),
  ];
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${pics.length ? '<Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${xml(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    // Cell styles: 1 header, 2 wrapped text, 3 date, 4 link.
    ['xl/styles.xml', `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF0C3C30"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFABE5B1"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1" ht="22" customHeight="1">${columns.map((c, i) => text(`${colName(i)}1`, c.title, 1)).join('')}</row>${body}</sheetData><autoFilter ref="A1:${last}"/>${links.length ? `<hyperlinks>${links.map(([ref], i) => `<hyperlink ref="${ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>` : ''}${pics.length ? '<drawing r:id="rIdPics"/>' : ''}</worksheet>`],
    ...(sheetRels.length ? [['xl/worksheets/_rels/sheet1.xml.rels', `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${sheetRels.join('')}</Relationships>`]] : []),
    ...(pics.length ? [
      ['xl/drawings/drawing1.xml', `${HEAD}<xdr:wsDr xmlns:xdr="${NS}/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS}/drawingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships">${pics.map(anchor).join('')}</xdr:wsDr>`],
      ['xl/drawings/_rels/drawing1.xml.rels', `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${pics.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.jpeg"/>`).join('')}</Relationships>`],
      ...pics.map((p, i) => [`xl/media/image${i + 1}.jpeg`, p.jpeg]),
    ] : []),
  ]);
}
