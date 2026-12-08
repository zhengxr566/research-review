import { useState } from 'react';
import { getGhConfig } from '../lib/github';
import { connectGitHub, disconnectGitHub } from '../lib/storage';
import { confirmDialog, useDialog } from '../store';
import { t } from '../i18n';

const PROBLEMS: Record<string, string> = {
  token: '令牌无效或已过期，或者没有访问这个仓库的权限。',
  repo: '找不到这个仓库。请检查「用户名/仓库名」，并确认令牌可以访问它。',
  'no-write': '令牌对这个仓库只有读取权限。请给令牌 Contents 的「Read and write」权限。',
  public: '这个仓库是公开的，所有人都能看到你的文献和笔记。请把仓库设为 Private 再连接。',
};

/** GitHub sync settings (web version) */
export default function SyncSettings({ onClose }: { onClose: () => void }) {
  const cur = getGhConfig();
  const [repo, setRepo] = useState(cur?.repo ?? '');
  const [token, setToken] = useState(cur?.token ?? '');
  const [branch, setBranch] = useState(cur?.branch ?? 'main');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(r)) return setMsg(t('仓库请写成「用户名/仓库名」，例如 tanaka/research-data'));
    setBusy(true);
    setMsg('');
    try {
      const problem = await connectGitHub({ repo: r, token: token.trim(), branch: branch.trim() || 'main' }, async () => {
        const merge = await askChoice();
        return merge;
      });
      if (problem === 'cancelled') return;
      if (problem) return setMsg(t(PROBLEMS[problem] ?? problem));
      onClose();
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form className="modal sync-modal" onMouseDown={(e) => e.stopPropagation()} onSubmit={connect} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h3>{t('GitHub 同步')}</h3>
        <p className="muted small">{t('数据和 PDF 保存在你自己的 GitHub 私有仓库里。每台设备填同样的仓库和令牌，就会同步同一份文献库。')}</p>
        <label className="field">
          <span>{t('私有仓库（用户名/仓库名）')}</span>
          <input autoFocus value={repo} placeholder="tanaka/research-data" onChange={(e) => setRepo(e.target.value)} />
        </label>
        <label className="field">
          <span>{t('访问令牌（Fine-grained token）')}</span>
          <input type="password" autoComplete="off" value={token} placeholder="github_pat_…" onChange={(e) => setToken(e.target.value)} />
        </label>
        <details className="sync-help">
          <summary>{t('怎么建仓库和令牌？')}</summary>
          <ol>
            <li>{t('在 GitHub 新建一个仓库，例如 research-data，选择 Private。')}</li>
            <li>{t('Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。')}</li>
            <li>{t('Repository access 选 Only select repositories，只选这个仓库；Permissions 里 Contents 设为 Read and write。')}</li>
            <li>{t('生成后复制令牌（github_pat_ 开头）粘贴到上面。令牌只保存在这台设备的浏览器里。')}</li>
          </ol>
        </details>
        <label className="field">
          <span>{t('分支')}</span>
          <input value={branch} onChange={(e) => setBranch(e.target.value)} />
        </label>
        {msg && <div className="login-msg">{msg}</div>}
        <div className="row gap end">
          {cur && (
            <button
              type="button"
              className="danger"
              onClick={async () => {
                if (await confirmDialog(t('停止同步'), t('这台设备停止和 GitHub 同步，数据仍保留在这台设备上。'), t('停止同步'))) {
                  await disconnectGitHub();
                  onClose();
                }
              }}
            >
              {t('停止同步')}
            </button>
          )}
          <div className="spacer" />
          <button type="button" onClick={onClose}>{t('取消')}</button>
          <button type="submit" className="primary" disabled={busy || !repo.trim() || !token.trim()}>{busy ? t('连接中…') : cur ? t('保存并同步') : t('连接并同步')}</button>
        </div>
      </form>
    </div>
  );
}

/** both sides have data: merge (true), use the repository's (false) or cancel (null) */
function askChoice(): Promise<boolean | null> {
  return new Promise((resolve) => {
    useDialog.getState().open({
      title: t('仓库里已经有数据'),
      message: t('这台设备上也有数据。选「合并」会把两边都保留（同一条记录以这台设备为准）；选「用仓库的」会先清空这台设备，再从仓库下载。'),
      fields: [{ key: 'how', type: 'select', label: t('处理方式'), value: 'replace', options: [{ value: 'replace', label: t('用仓库的（推荐，新设备选这个）') }, { value: 'merge', label: t('合并两边的数据') }] }],
      okText: t('继续'),
      resolve: (v) => resolve(v ? v.how === 'merge' : null),
    });
  });
}
