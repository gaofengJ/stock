import { useState } from 'react';
import { Popover } from 'antd';
import { changeClass, numberText } from '@/utils/format';
import usePulse from '../components/usePulse';

interface Boards {
  items: { code: string; name: string; pct: number }[];
  at: string;
}

export default function LiveBoards({ code, date }: { code: string; date: string }) {
  const [open, setOpen] = useState(false);
  const {
    data, loading, error, retry,
  } = usePulse<Boards>('live-boards', { code, date }, open, 60000);
  return (
    <div>
      <Popover
        title={`东财板块涨幅 ${date}`}
        trigger={['hover', 'focus', 'click']}
        onOpenChange={setOpen}
        content={(
          <div className="pulse-panel">
            {error && <button type="button" className="pulse-link" onClick={retry}>行情暂不可用，点击重试</button>}
            {loading && !data && '正在读取板块行情…'}
            {!error && data && (
              <>
                <p className="pulse-minor">
                  {new Date(data.at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
                  {' '}
                  采集。东财分类独立展示，不影响同花顺板块筛选。
                </p>
                {!data.items.length && '暂无相关板块'}
                {data.items.map((r, i) => (
                  <div className="pulse-rank" key={r.code}>
                    <span>{i < 3 ? <b>{r.name}</b> : r.name}</span>
                    <span className="pulse-minor">{r.code}</span>
                    <span className={changeClass(r.pct)}>
                      {numberText(r.pct, 2, true)}
                      %
                    </span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      >
        <button type="button" className="pulse-link">东财板块</button>
      </Popover>
    </div>
  );
}
