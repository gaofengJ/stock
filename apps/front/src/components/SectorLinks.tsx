'use client';

import Link, { InteractionButton } from '@/components/Interaction';
import { numberText, changeClass } from '@/utils/format';
import { Space, Popover } from 'antd';
import { useAccount } from '@/auth/Boundary';
import { allowedPath } from '@/auth/client';
import type { ClassifiedStock, SectorLink } from '@/api/sectors';
import { sectorKindLabel } from './sector-terminology';

export function sectorHref(sector: SectorLink, date?: string) {
  return `/analysis/sectors/?${new URLSearchParams({ kind: sector.type, code: sector.code, ...(date ? { date } : {}) })}`;
}
export default function SectorLinks({
  stock,
  type = 'I',
  date,
  moves,
}: {
  stock: ClassifiedStock;
  type?: 'I' | 'N';
  date?: string;
  moves?: Record<string, number>;
}) {
  const { user } = useAccount();
  const base = type === 'I' ? stock.industries : stock.topics;
  const links = moves ? [...(base || [])].sort((a, b) => (moves[b.code] ?? -Infinity) - (moves[a.code] ?? -Infinity)) : base;
  const label = (s: SectorLink) => (
    <>
      {s.name}
      {moves?.[s.code] != null && (
      <span className={changeClass(moves[s.code])}>
        {' '}
        {numberText(moves[s.code], 2, true)}
        %
      </span>
      )}
    </>
  );
  const visible = links?.slice(0, type === 'I' || moves ? 3 : 2) || [];
  if (!visible.length) return <span className="quote-flat">—</span>;
  const renderLink = (s: SectorLink) => (allowedPath(user, '/analysis/sectors') ? (
    <Link key={s.code} href={sectorHref(s, date)} title={`同花顺${sectorKindLabel(type)}${s.asOf ? `，成分截至${s.asOf}` : ''}`}>
      {label(s)}
    </Link>
  ) : (
    <span key={s.code}>{label(s)}</span>
  ));
  return (
    <Space size={6} wrap>
      {visible.map(renderLink)}
      {links!.length > visible.length && (
        <Popover
          title={`同花顺${sectorKindLabel(type)}`}
          content={(
            <Space wrap style={{ maxWidth: 360, maxHeight: 350, overflow: 'auto' }}>
              {links!.slice(moves ? 0 : visible.length).map(renderLink)}
            </Space>
          )}
          trigger={['hover', 'click']}
        >
          <InteractionButton intent="popover" aria-label={`展开其余${links!.length - visible.length}个${sectorKindLabel(type)}`}>
            <span>
              更多
              <span className="interaction-count">{links!.length - visible.length}</span>
            </span>
          </InteractionButton>
        </Popover>
      )}
    </Space>
  );
}
