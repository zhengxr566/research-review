import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { GH_FILE_LIMIT, storageUsage } from '../lib/storage';
import { useStore } from '../store';
import { t } from '../i18n';

type Usage = Awaited<ReturnType<typeof storageUsage>>;

/** sizes in B / KB / MB / GB */
export const fmtBytes = (n: number) =>
  n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B';

const GB = 1e9;

/** How much room the library takes: this browser (or disk), the PDFs, the GitHub repository */
export default function StorageDialog({ onClose }: { onClose: () => void }) {
  const [u, setU] = useState<Usage | null>(null);
  const [err, setErr] = useState('');
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const openPaper = useStore((s) => s.openPaper);
  useEffect(() => {
    storageUsage().then(setU, (e) => setErr((e as Error).message));
  }, []);

  const title = (id: string) => papers.find((p) => p.id === id)?.title || id;
  const pdfTotal = u ? [...u.sizes.values()].reduce((a, b) => a + b, 0) : 0;
  const biggest = u ? [...u.sizes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5) : [];
  const share = u?.used != null && u.quota ? u.used / u.quota : null;

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal storage-modal" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()} tabIndex={-1}>
        <h3>{t('存储空间')}</h3>
        {!u && !err && <p>{t('正在计算…')}</p>}
        {err && <p className="danger-text">{err}</p>}
        {u && (
          <>
            <section>
              <h4>{u.desktop ? t('本机磁盘（文献库文件夹所在）') : t('这个浏览器')}</h4>
              {u.used != null && u.quota ? (
                <>
                  <div className={'st-bar' + (share! > 0.8 ? ' warn' : '')}><span style={{ width: Math.min(100, share! * 100) + '%' }} /></div>
                  <div className="small">
                    {u.desktop
                      ? t('已用 {a}，共 {b}（剩余 {c}）', { a: fmtBytes(u.used), b: fmtBytes(u.quota), c: fmtBytes(u.quota - u.used) })
                      : t('已用 {a}，这个网站最多可用约 {b}', { a: fmtBytes(u.used), b: fmtBytes(u.quota) })}
                  </div>
                </>
              ) : (
                <div className="small muted">{t('无法读取这台设备的容量。')}</div>
              )}
              {!u.desktop && u.persisted === false && <div className="small warn-text">{t('浏览器没有允许「持久保存」：空间紧张时数据可能被清除。请开启同步或定期导出备份。')}</div>}
              {!u.desktop && u.persisted && <div className="small muted">{t('已开启持久保存：浏览器不会自动清除这些数据。')}</div>}
            </section>

            <section>
              <h4>{t('PDF')}</h4>
              <div className="small">{t('{n} 个 PDF，共 {s}', { n: u.sizes.size, s: fmtBytes(pdfTotal) })}{u.sizes.size ? ' · ' + t('平均 {s}', { s: fmtBytes(pdfTotal / u.sizes.size) }) : ''}</div>
              {u.synced && !u.desktop && papers.some((p) => p.hasFile && !u.sizes.has(p.id)) && (
                <div className="small muted">{t('另有 {n} 个 PDF 只在 GitHub 上，打开时才下载到这台设备。', { n: papers.filter((p) => p.hasFile && !u.sizes.has(p.id)).length })}</div>
              )}
              {biggest.length > 0 && (
                <>
                  <div className="small muted st-sub">{t('最大的几个：')}</div>
                  <ul className="st-list">
                    {biggest.map(([id, n]) => (
                      <li key={id} className={n >= GH_FILE_LIMIT && u.synced ? 'warn-text' : ''}>
                        <span className="st-name link-btn" title={title(id)} onClick={() => (onClose(), openPaper(id))}>{title(id)}</span>
                        <span className="st-size">{fmtBytes(n)}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            {u.synced && (
              <section>
                <h4>{t('GitHub 仓库')}</h4>
                {u.repo != null ? (
                  <>
                    <div className={'st-bar' + (u.repo > GB ? ' warn' : '')}><span style={{ width: Math.min(100, (u.repo / (5 * GB)) * 100) + '%' }} /></div>
                    <div className="small">{t('约 {s}（GitHub 建议 1 GB 以内，最多约 5 GB；数字有时会晚一些更新）', { s: fmtBytes(u.repo) })}</div>
                    {u.repo > GB && <div className="small warn-text">{t('仓库已超过 1 GB，同步会变慢。删除的 PDF 仍留在仓库历史里，不会让仓库变小。')}</div>}
                  </>
                ) : (
                  <div className="small muted">{t('无法读取仓库大小（离线或令牌无权限）。')}</div>
                )}
                {u.tooBig.length > 0 && (
                  <div className="small warn-text st-sub">
                    {t('以下 PDF 超过 100 MB，GitHub 不接受，只保存在这台设备上：')}
                    <ul className="st-list">
                      {u.tooBig.map((id) => (
                        <li key={id}>
                          <span className="st-name" title={title(id)}>{title(id)}</span>
                          <span className="st-size">{u.sizes.has(id) ? fmtBytes(u.sizes.get(id)!) : ''}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="small muted">{t('单个文件上限 100 MB。')}</div>
              </section>
            )}
          </>
        )}
        <div className="row gap">
          <div className="spacer" />
          <button className="primary" autoFocus onClick={onClose}>{t('关闭')}</button>
        </div>
      </div>
    </div>
  );
}
