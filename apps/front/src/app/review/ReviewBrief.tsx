'use client';

import {
  useEffect, useMemo, useRef, useState,
} from 'react';
import {
  Alert, Button, Checkbox, Input, Modal, Segmented, Space,
} from 'antd';
import type { MarketStats } from '@/api/market';
import { siteName } from '@/discovery/site';
import { copyText } from '@/utils/clipboard';
import { numberText } from '@/utils/format';

export type BriefFacts = {
  notice?: string;
  market?: MarketStats | null; fact: string; change: string;
  amounts: (number | null)[]; leaders: string[];
};
type Section = [string, string];

function renderBrief(canvas: HTMLCanvasElement, date: string, facts: BriefFacts, sections: Section[], dark: boolean) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('浏览器无法绘制长图，可复制文字。');
  const ink = dark ? '#f5f8ff' : '#152139';
  const muted = dark ? '#adbed7' : '#586984';
  const accent = dark ? '#ff7998' : '#d82452';
  const background = dark ? '#101a2c' : '#f2f5fa';
  const panel = dark ? '#1c2a42' : '#ffffff';
  const font = (size: number, weight = 400) => { ctx.font = `${weight} ${size}px "PingFang SC", "Microsoft Yahei", sans-serif`; };
  const rect = (x: number, y: number, w: number, h: number, color: string, radius = 0) => {
    ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(x, y, w, h, radius); ctx.fill();
  };
  const label = (s: string, x: number, y: number, size: number, color = ink, weight = 400) => {
    font(size, weight); ctx.fillStyle = color; ctx.fillText(s, x, y);
  };
  const { market, amounts } = facts;
  const chart = market && amounts.length > 1 && amounts.some((value) => value != null && value > 0);
  let top = 180;
  const cardHeight = chart ? 432 : 248;
  const headerHeight = top + (market ? cardHeight + 34 : 0);
  font(38);
  const paragraphs = sections.map(([title, body]) => {
    const lines: string[] = [];
    body.split(/\r?\n/).forEach((line) => {
      let buffer = '';
      Array.from(line).forEach((char) => {
        if (ctx.measureText(buffer + char).width > 894) {
          lines.push(buffer); buffer = '';
        }
        buffer += char;
      });
      lines.push(buffer);
    });
    return { title, lines, height: 144 + lines.length * 61 };
  });
  const height = headerHeight + paragraphs.reduce((sum, p) => sum + p.height + 28, 0) + 100;
  if (height > 12000) throw Error('文字过长，请精简后下载长图，或复制完整文字。');
  canvas.width = 1080; canvas.height = height;
  rect(0, 0, 1080, height, background);
  rect(56, 72, 12, 66, accent, 6);
  label('收盘手记', 96, 128, 68, ink, 700);
  label(date.replaceAll('-', ' / '), 682, 121, 42, muted, 500);
  if (market) {
    rect(48, top, 984, cardHeight, panel, 30);
    const delta = facts.change.slice(1);
    const stats = [
      ['成交额（亿元）', numberText(market.amount), delta || '全市场'],
      ['上涨 / 下跌', `${market.up ?? '—'} / ${market.down ?? '—'}`, `平盘 ${market.flat ?? '—'} 家`],
      ['涨停 / 跌停', `${market.limitUp ?? '—'} / ${market.limitDown ?? '—'}`, `最高 ${market.maxHeight ?? '—'} 板`],
    ];
    stats.forEach(([name, value, sub], i) => {
      const x = [92, 462, 787][i];
      label(name, x, top + 65, 30, muted);
      label(value, x, top + 142, 48, ink, 650);
      label(sub, x, top + 202, i === 0 ? 23 : 26, muted);
    });
    if (chart) {
      const bar = dark ? '#7596c9' : '#adbfda';
      const step = 892 / amounts.length;
      const peak = Math.max(...amounts.map((v) => v || 0));
      amounts.forEach((v, i) => {
        if (v == null) return;
        const h = (v / peak) * 100;
        rect(92 + step * i, top + 345 - h, step * 0.73, h, i === amounts.length - 1 ? accent : bar, 4);
      });
      label(`近 ${amounts.length} 个交易日成交额`, 92, top + 394, 25, muted);
    }
    top += cardHeight + 34;
  }
  paragraphs.forEach(({ title, lines, height: h }, index) => {
    rect(48, top, 984, h, panel, 30);
    label(`0${index + 1}`, 92, top + 75, 34, accent, 600);
    label(title, 164, top + 75, 40, ink, 600);
    lines.forEach((line, i) => label(line, 92, top + 152 + i * 61, 38));
    top += h + 28;
  });
  label(siteName, 58, top + 44, 28, muted, 600);
  label('个人复盘，仅供参考', 754, top + 44, 28, muted);
}

export default function ReviewBrief({
  date, facts, judgment, themes, names, onClose,
}: { date: string; facts: BriefFacts; judgment: string; themes: string; names: string[]; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [theme, setTheme] = useState('浅色');
  const [marketText, setMarketText] = useState(() => judgment.split('\n').filter((line) => line !== facts.fact).join('\n'));
  const [topicText, setTopicText] = useState(themes);
  const [leaders, setLeaders] = useState(true);
  const [stocks, setStocks] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const sections = useMemo(() => {
    const parts: Section[] = [];
    if (leaders && facts.leaders.length) parts.push(['涨停题材', facts.leaders.join('　')]);
    if (marketText.trim()) parts.push(['市场判断', marketText.trim()]);
    if (topicText.trim()) parts.push(['题材笔记', topicText.trim()]);
    if (stocks && names.length) parts.push(['观察名单', names.join('、')]);
    return parts;
  }, [facts, leaders, marketText, topicText, stocks, names]);
  const text = [`${date} 收盘手记`, facts.fact, ...sections.map(([title, body]) => `${title}\n${body}`), '个人复盘，仅供参考'].filter(Boolean).join('\n\n');
  const empty = !facts.market && !sections.length;
  useEffect(() => {
    setStatus('');
    if (!canvas.current) return;
    try {
      renderBrief(canvas.current, date, facts, sections, theme === '深色'); setError('');
    } catch (e) { setError((e as Error).message); }
  }, [date, facts, sections, theme]);
  const download = () => {
    canvas.current?.toBlob((blob) => {
      if (!blob) { setStatus('无法生成图片，请尝试复制文字。'); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = `${date}-收盘手记.png`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }, 'image/png');
  };
  return (
    <Modal
      title="复盘快报"
      open
      onCancel={onClose}
      width={920}
      centered
      className="review-dialog"
      footer={(
        <Space wrap>
          <span role="status">{status}</span>
          <Button disabled={empty} onClick={async () => setStatus(await copyText(text) ? '文字已复制' : '复制失败，请检查剪贴板权限')}>复制文字</Button>
          <Button disabled={!!error || empty} type="primary" onClick={download}>下载长图</Button>
        </Space>
      )}
    >
      <div className="brief-layout">
        <div className="brief-controls">
          {facts.notice && <Alert type="warning" message={facts.notice} description="快报只包含当前可用数据。需要补齐时，请返回复盘页重新获取。" />}
          <span>只在本机排版，修改仅应用于本次快报。请在分享前核对预览。</span>
          <Segmented aria-label="长图配色" value={theme} onChange={setTheme} options={['浅色', '深色']} />
          <div>市场判断</div>
          <Input.TextArea aria-label="快报市场判断" value={marketText} onChange={(e) => setMarketText(e.target.value)} rows={4} maxLength={4000} placeholder="可留空" />
          <div>题材笔记</div>
          <Input.TextArea aria-label="快报题材笔记" value={topicText} onChange={(e) => setTopicText(e.target.value)} rows={3} maxLength={4000} placeholder="可留空" />
          {!!facts.leaders.length && <Checkbox checked={leaders} onChange={(e) => setLeaders(e.target.checked)}>加入涨停题材前三</Checkbox>}
          {!!names.length && <Checkbox checked={stocks} onChange={(e) => setStocks(e.target.checked)}>加入观察名单（仅股票名）</Checkbox>}
          <span className="review-caption">不会自动加入操作、验证、风险笔记和个人总结。</span>
        </div>
        <div className="brief-paper">
          {(error || empty) && <Alert type="info" message={empty ? '暂无可用行情，写下判断即可生成快报。' : error} />}
          <canvas hidden={!!error || empty} ref={canvas} aria-label={text} />
        </div>
      </div>
    </Modal>
  );
}
