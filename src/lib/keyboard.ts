/** iPadOS opens the keyboard only for a field focused during the tap itself: hold it open until the real field is there */
export function primeKeyboard() {
  const i = document.createElement('input');
  i.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px';
  document.body.append(i);
  i.focus({ preventScroll: true });
  setTimeout(() => i.remove(), 1500);
}
