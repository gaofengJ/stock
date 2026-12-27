// Only market data is exported. Redirect stdout to a private .gz file.
const mysql = require('mysql2/promise');
const { createGzip } = require('node:zlib');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');

async function main() {
  const [from, to] = process.argv.slice(2);
  if (!(from === 'metadata' || /^\d{4}-\d\d-\d\d$/.test(from)) ||
      !/^\d{4}-\d\d-\d\d$/.test(to) || (from !== 'metadata' && from > to)) {
    throw new Error('Expected (metadata | first-day) last-day');
  }
  const e = process.env;
  const c = await mysql.createConnection({
    host: e.DB_HOST, port: Number(e.DB_PORT || 3306), user: e.DB_USERNAME,
    password: e.DB_PASSWORD, database: e.DB_DATABASE, dateStrings: true, rowsAsArray: true,
  });
  const gzip = createGzip({ level: 3 });
  const done = pipeline(gzip, process.stdout);
  async function line(k, sql, params = []) {
    const [rows] = await c.query(sql, params);
    if (!gzip.write(JSON.stringify([k, rows]) + '\n')) await once(gzip, 'drain');
  }
  try {
    await c.query('START TRANSACTION READ ONLY');
    if (from === 'metadata') {
      await line('cal','SELECT cal_date FROM t_source_trade_cal WHERE is_open=1 AND cal_date<=? ORDER BY cal_date',[to]);
      await line('identity','SELECT snapshot_key,data FROM t_source_stock_history ORDER BY snapshot_key');
      await line('aliases','SELECT old_code,new_code FROM t_source_bse_mapping ORDER BY old_code');
      await line('index','SELECT trade_date,ts_code,data FROM t_source_index_daily WHERE trade_date<=? ORDER BY trade_date,ts_code',[to]);
      await line('runs',"SELECT trade_date,task,status,daily_count,updated_at FROM t_sync_run WHERE task IN ('daily','strategy-factor','stock-insight') AND trade_date<=? ORDER BY trade_date,task",[to]);
      await line('signals','SELECT trade_date,signals FROM t_processed_stock_insight WHERE trade_date<=? ORDER BY trade_date',[to]);
    } else {
      const [days] = await c.query('SELECT cal_date FROM t_source_trade_cal WHERE is_open=1 AND cal_date BETWEEN ? AND ? ORDER BY cal_date',[from,to]);
      for (const [d] of days) {
        await line(d, 'SELECT ts_code,open,close,high,low,pre_close,vol,amount,up_limit,down_limit,turnover_rate_f,pct_chg,total_mv,circ_mv FROM t_source_daily WHERE trade_date=? AND vol>0',[d]);
        await line('f'+d,'SELECT data FROM t_source_strategy_factor WHERE trade_date=?',[d]);
      }
    }
  } finally {
    await c.rollback();
    await c.end();
    gzip.end();
    await done;
  }
}
main().catch(e => { console.error(e.code || e.message); process.exitCode=1; });
