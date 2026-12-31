/**
 * Colours of highlights in papers and of topic categories. The records keep the colour they were given (the keys below, also
 * known to older versions); how it looks is decided here, so marks made earlier look the same as new ones.
 */
const LOOK: Record<string, { name: string; ink: string; wash: string }> = {
  // name (t), ink: dots, edges and lines; wash: the pen stroke on the page, behind black text
  '#fde047': { name: '黄', ink: '#dfb02f', wash: '#fcebaa' },
  '#86efac': { name: '绿', ink: '#69a878', wash: '#cfe9cf' },
  '#93c5fd': { name: '蓝', ink: '#5b92c6', wash: '#cae0f6' },
  '#f9a8d4': { name: '粉', ink: '#d4759a', wash: '#f9d3e0' },
  '#fdba74': { name: '橙', ink: '#de8a4a', wash: '#fbd7b5' },
  '#c4b5fd': { name: '紫', ink: '#8b79c0', wash: '#ded6f3' },
  '#5eead4': { name: '青', ink: '#479f97', wash: '#c0e6e0' },
  '#fca5a5': { name: '红', ink: '#c9614f', wash: '#f5c8c0' },
  '#a5f3fc': { name: '', ink: '#8a9aa6', wash: '#dbe3e8' }, // put into a topic library without a category
};
export const PALETTE = Object.keys(LOOK).slice(0, 8);
export const markInk = (c: string) => LOOK[c]?.ink ?? c;
export const markWash = (c: string) => LOOK[c]?.wash ?? `color-mix(in srgb, ${c} 45%, #fff)`;
export const markName = (c: string) => LOOK[c]?.name ?? '';
