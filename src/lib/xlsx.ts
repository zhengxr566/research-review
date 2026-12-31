import type { Run } from './rich';

/** A small writer for Excel files (.xlsx): one sheet, a coloured header row that stays in view, filters, wrapped text. */
export interface XlsxCol {
  name: string;
  width: number; // px on screen
}
export type XlsxCell = string | number | Run[] | undefined;

const enc = new TextEncoder();
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** files packed without compression, which every program can open */
function zip(files: [string, string][]): Blob {
  const parts: Uint8Array[] = [], dir: Uint8Array[] = [];
  let at = 0;
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
    const common = (v: DataView, o: number) => {
      v.setUint16(o, 20, true), v.setUint16(o + 2, 0x0800, true), v.setUint16(o + 4, 0, true), v.setUint16(o + 6, time, true), v.setUint16(o + 8, date, true);
      v.setUint32(o + 10, crc, true), v.setUint32(o + 14, d.length, true), v.setUint32(o + 18, d.length, true), v.setUint16(o + 22, n.length, true);
    };
    const h = new Uint8Array(30 + n.length), hv = new DataView(h.buffer);
    hv.setUint32(0, 0x04034b50, true), common(hv, 4), h.set(n, 30);
    const c = new Uint8Array(46 + n.length), cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true), cv.setUint16(4, 20, true), common(cv, 6), cv.setUint32(42, at, true), c.set(n, 46);
    parts.push(h, d), dir.push(c);
    at += h.length + d.length;
  }
  const size = dir.reduce((s, x) => s + x.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true), ev.setUint16(8, files.length, true), ev.setUint16(10, files.length, true), ev.setUint32(12, size, true), ev.setUint32(16, at, true);
  return new Blob([...parts, ...dir, end] as BlobPart[], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const esc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

export function makeXlsx(title: string, cols: XlsxCol[], rows: XlsxCell[][], freeze = 0): Blob {
  const fz = Math.min(freeze, cols.length - 1);
  const pane = fz > 0 ? `<pane xSplit="${fz}" ySplit="1" topLeftCell="${colName(fz)}2" activePane="bottomRight" state="frozen"/>` : '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
  const cell = (v: XlsxCell, r: number, c: number, s: number) => {
    const ref = colName(c) + r;
    if (v === undefined || v === '') return `<c r="${ref}" s="${s}"/>`;
    if (typeof v === 'number') return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
    if (Array.isArray(v)) {
      // Excel cannot highlight single words: a cell highlighted as a whole is filled, single words get coloured letters
      const full = v.every((x) => x.mark || !x.text.trim());
      let left = 32767;
      const runs = v.map((x) => {
        const part = x.text.slice(0, left);
        left -= part.length;
        const look = (x.b ? '<b/>' : '') + (x.i ? '<i/>' : '') + (x.s ? '<strike/>' : '') + (x.mark && !full ? '<color rgb="FFC05A00"/>' : '') + '<sz val="11"/>' + (x.u ? '<u/>' : '') + '<rFont val="Calibri"/>';
        return part && `<r><rPr>${look}</rPr><t xml:space="preserve">${esc(part)}</t></r>`;
      });
      return `<c r="${ref}" s="${full ? 3 : s}" t="inlineStr"><is>${runs.join('')}</is></c>`;
    }
    return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v.replace(/\r\n?/g, '\n').slice(0, 32767))}</t></is></c>`; // Excel's limit for one cell
  };
  const name = esc((title.replace(/[\\/?*[\]:]/g, ' ').replace(/^'+|'+$/g, '').trim() || 'Sheet1').slice(0, 31));
  const last = colName(Math.max(0, cols.length - 1)) + (rows.length + 1);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pkg = 'http://schemas.openxmlformats.org/package/2006';
  const border = '<border><left style="thin"><color rgb="FFD9D9D4"/></left><right style="thin"><color rgb="FFD9D9D4"/></right><top style="thin"><color rgb="FFD9D9D4"/></top><bottom style="thin"><color rgb="FFD9D9D4"/></bottom><diagonal/></border>';
  return zip([
    ['[Content_Types].xml', `${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${name.replace(/'/g, "''")}'!$A$1:$${last.replace(/(\d+)/, '$$$1')}</definedName></definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2A4858"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDEEA0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${border}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(6, Math.round(c.width / 7))}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1">${cols.map((c, i) => cell(c.name, 1, i, 1)).join('')}</row>${rows.map((r, y) => `<row r="${y + 2}">${cols.map((_, x) => cell(r[x], y + 2, x, 2)).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`],
  ]);
}
