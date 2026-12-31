import type { Run } from './rich';

/** A small writer for Excel files (.xlsx): one sheet, a coloured header row that stays in view, filters, wrapped text. */
export interface XlsxCol {
  name: string;
  width: number; // px on screen
}
export type XlsxValue = string | number | Run[] | undefined;
export interface XlsxCell {
  v: XlsxValue;
  bg?: string; // #rrggbb
  fg?: string;
  al?: 'center' | 'right';
}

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

export function makeXlsx(title: string, cols: XlsxCol[], rows: XlsxCell[][], freeze = 0, heights: (number | undefined)[] = []): Blob {
  const argb = (c: string) => 'FF' + c.slice(1).toUpperCase();
  // the looks in use, each once; the first ones are the plain sheet, the header and a normal cell
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>', '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'];
  const solid = (c: string) => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', solid('FF2A4858')];
  const xf = (font: number, fill: number, al: string) => `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${al} wrapText="1"/></xf>`;
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', xf(1, 2, 'vertical="center"')];
  const once = (list: string[], x: string) => (list.includes(x) ? list.indexOf(x) : list.push(x) - 1);
  const look = (bg?: string, fg?: string, al = 'left') =>
    once(xfs, xf(fg ? once(fonts, `<font><sz val="11"/><color rgb="${argb(fg)}"/><name val="Calibri"/></font>`) : 0, bg ? once(fills, solid(argb(bg))) : 0, `horizontal="${al}" vertical="top"`));
  const fz = Math.min(freeze, cols.length - 1);
  const pane = fz > 0 ? `<pane xSplit="${fz}" ySplit="1" topLeftCell="${colName(fz)}2" activePane="bottomRight" state="frozen"/>` : '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
  const cell = (x: XlsxCell, r: number, c: number, head = false) => {
    const v = x.v, ref = colName(c) + r;
    const marked = Array.isArray(v) && v.every((k) => k.mark || !k.text.trim());
    const s = head ? 1 : look(x.bg ?? (marked ? '#fdeea0' : undefined), x.fg, x.al);
    if (v === undefined || v === '') return `<c r="${ref}" s="${s}"/>`;
    if (typeof v === 'number') return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
    if (Array.isArray(v)) {
      // Excel cannot highlight single words: a cell highlighted as a whole is filled, single words get coloured letters
      let left = 32767;
      const runs = v.map((k) => {
        const part = k.text.slice(0, left);
        left -= part.length;
        const ink = k.mark && !marked ? 'FFC05A00' : x.fg && argb(x.fg);
        const pr = (k.b ? '<b/>' : '') + (k.i ? '<i/>' : '') + (k.s ? '<strike/>' : '') + (ink ? `<color rgb="${ink}"/>` : '') + '<sz val="11"/>' + (k.u ? '<u/>' : '') + '<rFont val="Calibri"/>';
        return part && `<r><rPr>${pr}</rPr><t xml:space="preserve">${esc(part)}</t></r>`;
      });
      return `<c r="${ref}" s="${s}" t="inlineStr"><is>${runs.join('')}</is></c>`;
    }
    return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v.replace(/\r\n?/g, '\n').slice(0, 32767))}</t></is></c>`; // Excel's limit for one cell
  };
  const body = rows.map((r, y) => `<row r="${y + 2}"${heights[y] ? ` ht="${Math.min(409, Math.round(heights[y]! * 0.75))}" customHeight="1"` : ''}>${cols.map((_, x) => cell(r[x], y + 2, x)).join('')}</row>`).join(''); // before the styles are written: it collects them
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
    ['xl/styles.xml', `${head}<styleSheet xmlns="${main}"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${border}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(6, Math.round(c.width / 7))}" customWidth="1"/>`).join('')}</cols><sheetData><row r="1">${cols.map((c, i) => cell({ v: c.name }, 1, i, true)).join('')}</row>${body}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`],
  ]);
}
