/**
 * Pictures shown on cards. A picture is stored once in db.cardImages (its own table, so editing a card
 * never re-sends its picture when syncing); the card keeps the picture's id and size for the board layout.
 */
import { nanoid } from 'nanoid';
import { db, type Card } from '../db';
import { updateCard } from './cards';

/** longest side kept: sharp on screen and in exported images, small enough to sync */
const MAX_SIDE = 1600;
/** a PNG (screenshot, diagram) stays a PNG up to this size, otherwise it becomes a JPEG */
const PNG_MAX = 700 * 1024;

const isImage = (f: Blob) => /^image\//.test(f.type);
export const firstImage = (files: FileList | File[] | null | undefined) => [...(files ?? [])].find(isImage) ?? null;

async function decode(file: Blob): Promise<{ src: CanvasImageSource; w: number; h: number; close?: () => void }> {
  if ('createImageBitmap' in window) {
    const bm = await createImageBitmap(file);
    return { src: bm, w: bm.width, h: bm.height, close: () => bm.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { src: img, w: img.naturalWidth, h: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** scale a picture down to MAX_SIDE and encode it as a data URL */
export async function prepareImage(file: Blob): Promise<{ data: string; w: number; h: number }> {
  const img = await decode(file);
  const k = Math.min(1, MAX_SIDE / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * k));
  const h = Math.max(1, Math.round(img.h * k));
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  if (file.type !== 'image/png') (ctx.fillStyle = '#ffffff'), ctx.fillRect(0, 0, w, h); // JPEG has no transparency
  ctx.drawImage(img.src, 0, 0, w, h);
  img.close?.();
  let data = file.type === 'image/png' || file.type === 'image/gif' ? cv.toDataURL('image/png') : '';
  if (!data || data.length * 0.75 > PNG_MAX) {
    if (data) {
      // too large as PNG: put it on white and use JPEG
      const c2 = document.createElement('canvas');
      c2.width = w;
      c2.height = h;
      const x = c2.getContext('2d')!;
      x.fillStyle = '#ffffff';
      x.fillRect(0, 0, w, h);
      x.drawImage(cv, 0, 0);
      data = c2.toDataURL('image/jpeg', 0.88);
    } else data = cv.toDataURL('image/jpeg', 0.88);
  }
  return { data, w, h };
}

/** put a picture on a card and show the card as a picture; the card's previous picture is removed */
export async function setCardImage(cardId: string, file: Blob) {
  const { data, w, h } = await prepareImage(file);
  const card = await db.cards.get(cardId);
  if (!card) return;
  const id = nanoid();
  await db.cardImages.put({ id, data, at: Date.now() });
  await updateCard(cardId, { image: { id, w, h }, asImage: true, asText: undefined });
  if (card.image && card.image.id !== id) await db.cardImages.delete(card.image.id);
}

/** remove a card's picture (the card goes back to showing its entries) */
export async function removeCardImage(card: Card) {
  if (card.image) await db.cardImages.delete(card.image.id);
  await updateCard(card.id, { image: undefined, asImage: undefined });
}

/** the height a card's picture takes at card width w (a placeholder when it has none yet) */
export const imageHeight = (c: Card, w: number) => (c.image ? Math.max(24, Math.round(((w - 32) * c.image.h) / c.image.w)) : 72);
