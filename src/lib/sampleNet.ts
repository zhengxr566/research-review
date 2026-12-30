/**
 * A sample card network (in Japanese) that shows every element of a board, for people opening the app for the first time.
 * It is ordinary data: it can be edited or deleted like any other network. Its citation cards are not tied to library papers.
 */
import { db, type BoardCard } from '../db';
import { cardId as boardId } from './board';
import { addFrame, addRow, createCard, linkCards, placeCard, updateLink } from './cards';
import { createNet, ensureNets } from './questions';

export const SAMPLE_NAME = 'サンプル：カードネットワークの使い方';

export async function createSampleNet() {
  const net = await createNet(SAMPLE_NAME);
  const put = async (kind: string, title: string, x: number, y: number, rows: (string | [string, number])[] = [], extra: Record<string, unknown> = {}) => {
    const id = await createCard(kind, title, extra);
    const ids: string[] = [];
    for (const r of rows) ids.push(typeof r === "string" ? await addRow(id, r) : await addRow(id, r[0], r[1]));
    await placeCard(net, id, x, y);
    return { id, rows: ids };
  };
  const look = (cardId: string, changes: Partial<BoardCard>) => db.boardCards.update(boardId(net, 'c:' + cardId), changes);
  const frame = async (x: number, y: number, w: number, h: number, text: string, color: string, highlight = false) => {
    const id = await addFrame(net, x, y, w, h, text);
    await db.boardCards.update(id, { color, ...(highlight ? { highlight } : {}) });
  };

  // ---- how to use (a text note in a highlighted frame) ----
  const guide = await put('note', '使い方', 40, 60, [], {
    asText: true,
    note: [
      '・空白をダブルクリック：新しいカード（左上のボタンからも）',
      '・カードの縁の丸をドラッグ：線でつなぐ（条目の右の丸からも）',
      '・ダブルクリック：タイトルや条目を編集。タイトルの後に Enter で条目へ、条目で Enter で次の条目',
      '・線をクリック：文字・色・点線・矢印・反論を設定',
      '・Ctrl を押しながら右端／下端をドラッグ：大きさを変える',
      '・Shift を押しながらドラッグ／クリック：複数選択してまとめて移動',
      '・右クリック：カードや線のメニュー（枝の折りたたみ、テキストメモ化など）',
      '・Ctrl+Z：元に戻す　Ctrl+S：保存して同期　F：全体を表示',
    ].join('\n'),
  });
  await look(guide.id, { w: 520 });
  await frame(20, 20, 560, 300, 'はじめに：このボードは自由に編集・削除できます', 'yellow', true);

  // ---- citations (source cards) ----
  const s1 = await put('source', '山田 2020', 40, 380, [['参加者の防災意識が有意に向上した', 12], ['効果は半年後も持続していた', 15]], { url: 'https://example.org/yamada2020' });
  const s2 = await put('source', 'Smith 2018', 40, 580, [['Short-term effects fade within a year', 4]]);
  const s3 = await put('source', '佐藤 2021', 40, 780, [['参加者の多くは 60 代以上', 8]]);
  await frame(20, 340, 280, 620, '引文カード（ページ付き）', 'green');

  // ---- knowledge cards ----
  const k1 = await put('card', '防災教育は意識を高める', 380, 380, ['ワークショップ型が効果的', '継続して実施することが必要']);
  const k2 = await put('card', '参加者の偏り', 380, 600, ['高齢者が中心', '若年層へのアプローチが不足']);
  const k3 = await put('card', '', 380, 800, ['タイトルを隠したカード', '右クリックで表示に戻せる'], { noTitle: true });
  const k4 = await put('card', '関連研究（枝を折りたたみ中）', 380, 960, ['右上の +2 を押すと開く']);
  const s4 = await put('source', '田中 2019', 40, 1000, [['学校での防災教育の事例', 3]]);
  const s5 = await put('source', 'Lee 2022', 40, 1180, [['Online drills for young residents', 7]]);

  // ---- topics ----
  const t1 = await put('topic', '研究テーマ：地域防災教育の効果', 740, 380);
  const t2 = await put('topic', '調査方法', 740, 640, [], { titleOnly: true });
  const t3 = await put('topic', '今後の課題', 740, 800);

  // ---- a free note ----
  const n1 = await put('note', 'メモ', 1080, 380, ['次は若年層向けの手法を調べる', 'オンライン訓練の事例も集める']);

  // ---- lines ----
  await linkCards(s1.id, k1.id, { fromRow: s1.rows[0] }); // from one entry of a citation
  await linkCards(s2.id, k1.id, { tone: 'refutes', label: '反論' }); // a refuting source (red)
  await linkCards(s3.id, k2.id, { fromRow: s3.rows[0] });
  await linkCards(k1.id, t1.id); // knowledge cards point to their topic by a line; its list holds sub-topics
  await linkCards(k2.id, t1.id);
  await linkCards(t1.id, t2.id); // a topic pointing to a topic lists it as a sub-topic
  await linkCards(t1.id, t3.id);
  await linkCards(k2.id, t3.id);
  const memo = await linkCards(n1.id, t1.id, { label: 'メモ' });
  const rel = await linkCards(k2.id, k3.id, { fromRow: k2.rows[1], label: '関連' });
  await linkCards(k4.id, s4.id, { label: '参照' }); // folding a card hides the cards it points to
  await linkCards(k4.id, s5.id);
  if (memo) await updateLink(memo, { color: 'gray', dash: 'dashed' });
  if (rel) await updateLink(rel, { color: 'black', dash: 'dashed', arrow: 'both' });

  // wider cards so the sample's entries read in full
  for (const c of [s1, s2, s3, s4, s5]) await look(c.id, { w: 240 });
  for (const c of [k1, k2, k3, k4]) await look(c.id, { w: 280 });
  for (const c of [t1, t2, t3]) await look(c.id, { w: 280 });

  // the citations 「関連研究」 points to 「関連研究」 are folded away (+2)
  await look(k4.id, { collapsed: true });
  return net;
}

/** On a first start with nothing stored (and no sync set up), add the sample once and show it */
export async function addSampleOnFirstStart() {
  if (localStorage.getItem('rr.sampleAdded') || localStorage.getItem('rr.gh')) return null;
  localStorage.setItem('rr.sampleAdded', '1');
  const [papers, cards, boards] = await Promise.all([db.papers.count(), db.cards.count(), db.boardCards.count()]);
  if (papers || cards || boards) return null;
  await ensureNets(); // the user's own empty network comes first
  return createSampleNet();
}
