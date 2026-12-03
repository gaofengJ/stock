// Runs inside the deployed backend image with the same normalizer and article identities.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { normalizeNews, sqlDate } = require('./dist/modules/news/news.normalize');
const { hashText } = require('./dist/modules/news/news.rules');
const { sourceByCode } = require('./dist/modules/news/news.sources');
const db = require('./dist/migration-data-source').default;

async function importBatch(q, batch) {
  const { artifact, digest, source, feed } = batch;
  const generated = sqlDate(new Date(feed.generated_at));
  const config = sourceByCode(source);
  const articles = feed.items.map(raw => normalizeNews(raw, config));
  if (articles.some(item => !item)) throw Error('Unexpected invalid article');
  const unique = new Map(articles.map(item => [item.key, item]));
  const keyHash = createHash('sha256').update([...unique.keys()].sort().join('\n')).digest('hex');
  const [prior] = await q.query('SELECT * FROM t_news_batch_receipt WHERE artifact_id=?', [artifact]);
  if (prior) {
    if (prior.digest !== digest || prior.keys_hash !== keyHash) throw Error('Receipt mismatch');
    return { replay: true, keys: unique.size, keyHash };
  }
  const [state] = await q.query('SELECT enabled,last_success FROM t_news_source WHERE source=?', [source]);
  if (!state?.enabled) throw Error('News source is disabled');
  const [watermark] = await q.query('SELECT MAX(generated_at) AS t FROM t_news_batch_receipt WHERE source=?', [source]);
  const historical = [state.last_success, watermark.t].some(t => t && new Date(t) > new Date(feed.generated_at));
  let added = 0;
  for (const item of unique.values()) {
    let [row] = await q.query('SELECT id,title,body FROM t_news_item WHERE source=? AND dedupe_key=?',
      [source, item.key]);
    if (!row) {
      const inserted = await q.query(
        'INSERT INTO t_news_item(source,dedupe_key,kind,title,body,original_url,important,published_at,time_basis,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))',
        [source, item.key, item.kind, item.title, item.body, item.url, sqlDate(item.date), item.timeBasis]);
      added += 1;
      row = { id: inserted.insertId, title: item.title, body: item.body };
    }
    const changed = row.title !== item.title || row.body !== item.body;
    if (changed && historical) continue; // Backfill missing identities without reverting later edits.
    if (changed) {
      const textHash = hashText(item.title + '\n' + item.body);
      await q.query('DELETE x FROM t_news_stock x JOIN t_news_rule r ON r.news_id=x.news_id WHERE r.news_id=? AND r.text_hash<>?', [row.id, textHash]);
      await q.query('DELETE FROM t_news_rule WHERE news_id=? AND text_hash<>?', [row.id, textHash]);
      await q.query('UPDATE t_news_item SET title=?,body=?,original_url=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?',
        [item.title, item.body, item.url, row.id]);
    }
    if (item.sourceHash && !historical) {
      await q.query('DELETE FROM t_news_translation WHERE news_id=? AND source_hash<>?', [row.id, item.sourceHash]);
    }
    if (item.translation?.title) {
      const t = item.translation;
      const update = historical ? 'news_id=VALUES(news_id)' :
        'source_hash=VALUES(source_hash),title=VALUES(title),body=VALUES(body),engine=VALUES(engine),model=VALUES(model),updated_at=UTC_TIMESTAMP(3)';
      await q.query('INSERT INTO t_news_translation(news_id,source_hash,title,body,engine,model,updated_at) VALUES(?,?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE ' + update,
        [row.id, t.sourceHash, t.title, t.body, t.engine, t.model]);
    }
    await q.query('INSERT IGNORE INTO t_news_index_queue(news_id) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM t_news_rule WHERE news_id=?)', [row.id,row.id]);
  }
  const found = await q.query('SELECT dedupe_key FROM t_news_item WHERE source=? AND dedupe_key IN (?)',
    [source, [...unique.keys()]]);
  const actual = createHash('sha256').update(found.map(r => r.dedupe_key).sort().join('\n')).digest('hex');
  if (actual !== keyHash) throw Error('Stored article identities differ from batch');
  await q.query('INSERT INTO t_news_batch_receipt(artifact_id,run_id,source,digest,generated_at,item_count,keys_hash,committed_at) VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(3))',
    [artifact, batch.run, source, digest, generated, unique.size, keyHash]);
  if (!historical && Date.now() - Date.parse(feed.generated_at) < 45 * 60 * 1000) {
    await q.query("UPDATE t_news_source SET status='ok',last_attempt=UTC_TIMESTAMP(3),last_success=?,last_error='',last_added=?,consecutive_failures=0 WHERE source=? AND enabled=1 AND (last_success IS NULL OR last_success<=?)",
      [generated, added, source, generated]);
  }
  return { replay: false, keys: unique.size, keyHash };
}

(async () => {
  const batch = JSON.parse(readFileSync(0, 'utf8'));
  if (process.env.DB_DATABASE !== 'stock' && process.env.DB_DATABASE !== 'stock_news_batch_rehearsal')
    throw Error('Unexpected target schema');
  await db.initialize();
  const q = db.createQueryRunner();
  try {
    await q.connect();
    const [lock] = await q.query("SELECT GET_LOCK(CONCAT(DATABASE(),':news-sync'),15) AS ok");
    if (Number(lock.ok) !== 1) throw Error('Collector busy');
    await q.startTransaction('READ COMMITTED');
    const result = await importBatch(q, batch);
    await q.commitTransaction();
    console.log(JSON.stringify(result));
  } finally {
    if (q.isTransactionActive) await q.rollbackTransaction();
    await q.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(),':news-sync'))");
    await q.release();
    await db.destroy();
  }
})().catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
