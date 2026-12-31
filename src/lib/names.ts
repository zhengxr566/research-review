/** Author names as they are stored: "family, given", or one name without a comma (an organisation, or a name not taken apart). */
export interface Name { fam: string; giv: string }

export const joinName = (n: Name): string => {
  const f = n.fam.trim(), g = n.giv.trim();
  return f && g ? `${f}, ${g}` : f || g;
};

/** "Harb, Ph.D.": what follows the comma is no given name */
export const DEGREE = /^(ph\.?\s?d|m\.?\s?d|dr|m\.?\s?sc|b\.?\s?sc|m\.?\s?eng|p\.?\s?e|jr|sr)\.?$/i;

const KANJI_NAME = /^([\u3040-\u30ff\u3400-\u9fff々]{1,3})[\s\u3000]+([\u3040-\u30ff\u3400-\u9fff々]{1,4})$/;
/** `typed`: just written by the user, so "高野 太郎" is taken apart too; stored names without a comma are shown whole */
export function readName(a: string, typed = false): Name {
  const m = /^([^,，]*)[,，](.*)$/s.exec(a);
  if (m) return { fam: m[1].trim(), giv: m[2].trim() };
  const k = typed ? KANJI_NAME.exec(a.trim()) : null;
  return k ? { fam: k[1], giv: k[2] } : { fam: a.trim(), giv: '' };
}

/** 「景観の分析\nAnalysis of Landscape in Rural Areas」 → 「景観の分析」: a Japanese or Chinese title without the English one behind it (a few words, or a subtitle after a colon or dash, stay) */
export function mainTitle(title: string): string {
  const m = /^(.*[\u3040-\u30ff\u3400-\u9fff][^A-Za-z]*?)\s+([A-Za-z][^\u3040-\u30ff\u3400-\u9fff]*)$/s.exec(title.trim());
  if (!m || m[2].trim().split(/\s+/).length < 4) return title;
  const main = m[1].trim(), end = main.slice(-1);
  // a colon, or a dash that does not close 「－…－」, leads to a subtitle
  const open = /[:：]/.test(end) || (/[-－–—―~～]/.test(end) && main.split(end).length % 2 === 0);
  return open ? title : main;
}

/** a list of authors → one each: separated by ; 、 or lines, or BibTeX's "Smith, John and Wang, Li" (not "Land and Transport") */
export function splitNames(s: string): string[] {
  return s
    .split(/[;；、\r\n]+/)
    .flatMap((x) => {
      const and = x.split(/\s+and\s+/);
      return and.length > 1 && and.every((y) => /[,，]/.test(y)) ? and : [x];
    })
    .map((x) => x.trim())
    .filter((x) => /[^\s,，]/.test(x));
}
