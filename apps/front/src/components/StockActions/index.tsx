/* eslint-disable react/jsx-props-no-spreading */

'use client';

import {
  ComponentRef, KeyboardEvent, useRef, useState,
} from 'react';
import { Button, Popover, Tooltip } from 'antd';
import {
  ExperimentOutlined, CaretDownOutlined, CopyOutlined, EyeOutlined, FileTextOutlined, PlusOutlined,
} from '@ant-design/icons';
import Link from 'next/link';
import { InteractionButton } from '@/components/Interaction';
import { useAccount } from '@/auth/Boundary';
import { allowedPath } from '@/auth/client';
import {
  canViewStockChart, stockHref, stockSymbol, validStockCode,
} from '@/utils/stock-interaction';
import { CollectButton } from '@/components/ResearchCollection';
import { useStockActions } from './context';
import { useStockList } from './ListScope';
import './stock-actions.css';

interface Props {
  code: string; name?: string; date?: string; label?: React.ReactNode;
  className?: string;
  researchHref?: string;
  showIndicator?: boolean; showCollect?: boolean;
  navigation?: readonly unknown[];
  onChart?: (rows: any[]) => void; onDetails?: () => void; chartOpen?: boolean;
}
/** Explicit actions keep stock navigation separate from page-specific selection. */
export default function StockActions({
  code, name, date, label = '股票操作', onChart, onDetails, researchHref, chartOpen = false, navigation, className = '', showIndicator = true, showCollect = true,
}: Props) {
  const { user } = useAccount();
  const actions = useStockActions();
  const listRows = useStockList();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<ComponentRef<typeof Button>>(null);
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); triggerRef.current?.focus(); }
  };
  if (!validStockCode(code)) return <span>{label}</span>;
  const symbol = stockSymbol(code);
  const canDetails = allowedPath(user, '/basic/stock/detail');
  const canChart = canViewStockChart(user);
  let chartHint: string | undefined;
  if (!canChart) chartHint = '当前账号没有个股K线权限';
  else if (chartOpen) chartHint = '正在查看该股票K线';
  return (
    <Popover
      placement="bottomLeft"
      arrow={false}
      overlayClassName="stock-actions-popover"
      trigger={['hover', 'click']}
      mouseEnterDelay={0.15}
      mouseLeaveDelay={0.15}
      open={open}
      onOpenChange={setOpen}
      title={(
        <span className="stock-actions-title">
          <strong>{name || symbol}</strong>
          <span>{code}</span>
        </span>
      )}
      getPopupContainer={(trigger) => trigger.closest<HTMLElement>('.ant-modal-content, .ant-drawer-content') || document.body}
      content={(
        <div className="stock-actions-menu">
          {canDetails ? (
            <Link className="stock-action-item" aria-label="个股详情" href={stockHref(code, date)} onKeyDown={closeOnEscape} onClick={() => { setOpen(false); onDetails?.(); }}>
              <FileTextOutlined />
              <span>个股详情</span>
            </Link>
          ) : <Tooltip title="当前账号没有个股详情权限"><span><Button className="stock-action-item" type="text" icon={<FileTextOutlined />} aria-label="个股详情" disabled>个股详情</Button></span></Tooltip>}
          <Tooltip title={chartHint}>
            <span>
              <Button className="stock-action-item" type="text" icon={<EyeOutlined />} aria-label="预览K线" disabled={!canChart || chartOpen} onKeyDown={closeOnEscape} onClick={() => { setOpen(false); const rows = navigation || listRows(); if (onChart) onChart([...rows]); else actions.openChart({ code, name, date }, rows); }}>预览K线</Button>
            </span>
          </Tooltip>
          {researchHref && (
            <Link className="stock-action-item" href={researchHref} onKeyDown={closeOnEscape} onClick={() => setOpen(false)}>
              <ExperimentOutlined />
              <span>入选依据</span>
            </Link>
          )}
          {showCollect && (
          <CollectButton
            label="收录股票线索"
            className="stock-action-item"
            type="text"
            icon={<PlusOutlined />}
            onAction={() => setOpen(false)}
            item={{
              id: `stock:${code}`, kind: 'stock', date: date || (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('date') || '' : ''), title: `${name || symbol} ${code}`, code, name: name || symbol, url: typeof window !== 'undefined' ? window.location.href : stockHref(code, date), note: '从研究页面加入，仍需核验候选条件及风险。',
            }}
          />
          )}
          <div className="stock-action-copy">
            <Button className="stock-action-item" type="text" icon={<CopyOutlined />} aria-label="复制代码" onKeyDown={closeOnEscape} onClick={() => { setOpen(false); actions.copyCode(code); }}>复制代码</Button>
          </div>
        </div>
      )}
    >
      <InteractionButton ref={triggerRef} className={`stock-action-trigger ${className}`} intent="popover" icon={showIndicator ? undefined : null} aria-label={`${name || symbol}股票操作`} aria-haspopup="dialog" aria-expanded={open} title="" onKeyDown={closeOnEscape}>{label}</InteractionButton>
    </Popover>
  );
}
export function StockLink({ label, ...props }: Props) {
  return <StockActions {...props} label={label || props.name || stockSymbol(props.code)} />;
}

/** One shared two-line identity keeps both name and code aligned and actionable. */
export function StockIdentity({
  code, name, className = '', ...props
}: Omit<Props, 'label'>) {
  return (
    <StockActions
      {...props}
      code={code}
      name={name}
      showIndicator={false}
      className={`stock-identity-trigger ${className}`}
      label={(
        <span className="stock-identity-text">
          <span className="stock-identity-heading">
            <span className="stock-identity-name">{name || stockSymbol(code)}</span>
            <CaretDownOutlined className="stock-identity-arrow" aria-hidden />
          </span>
          <span className="stock-identity-code">{code}</span>
        </span>
      )}
    />
  );
}
