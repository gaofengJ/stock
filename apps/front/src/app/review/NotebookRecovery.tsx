import { useMemo, useState } from 'react';
import { Checkbox, Modal } from 'antd';
import type { LocalNotebook } from './local-notebook';
import type { NotebookContent } from './notebook-model';
import { recoveryDifferences, restoreSelected } from './notebook-recovery';

export default function NotebookRecovery({
  server, revision, draft, onClose, onRestore,
}: {
  server: NotebookContent; revision: number; draft: LocalNotebook;
  onClose: () => void; onRestore: (content: NotebookContent) => void;
}) {
  const changes = useMemo(() => recoveryDifferences(server, draft), [server, draft]);
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <Modal
      className="review-dialog notebook-history-modal"
      open
      centered
      width={760}
      title="核对本机草稿与服务器新版"
      cancelText="继续使用服务器版本"
      okText="恢复选中内容"
      okButtonProps={{ disabled: !selected.length }}
      onCancel={onClose}
      onOk={() => onRestore(restoreSelected(server, changes, selected))}
    >
      <p>{`本机草稿基于版本 ${draft.revision}，服务器已更新至版本 ${revision}。`}</p>
      <p>{changes.length ? '仅勾选需要用本机内容替换的项。其余保留服务器版本。核对后仍需手动保存复盘。' : '没有需要恢复的差异。'}</p>
      {changes.map((item) => (
        <section key={item.id} className="notebook-difference">
          <Checkbox
            checked={selected.includes(item.id)}
            onChange={(e) => setSelected(e.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))}
          >
            {item.title}
          </Checkbox>
          <div>
            <div>
              服务器新版
              <pre>{item.server || '（空）'}</pre>
            </div>
            <div>
              本机草稿
              <pre>{item.local || '（空）'}</pre>
            </div>
          </div>
        </section>
      ))}
    </Modal>
  );
}
