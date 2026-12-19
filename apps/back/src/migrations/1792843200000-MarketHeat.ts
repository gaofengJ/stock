import { MigrationInterface, QueryRunner } from 'typeorm';

export class MarketHeat1792843200000 implements MigrationInterface {
  name = 'MarketHeat1792843200000';

  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE IF NOT EXISTS t_market_heat (
 trade_date DATE NOT NULL,
 slot SMALLINT UNSIGNED NOT NULL COMMENT '北京时间零点起分钟数',
 lists JSON NOT NULL,
 PRIMARY KEY(trade_date,slot)
 ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='多平台热股名次快照'`);
  }

  async down() {
    throw Error('回退应用时保留历史榜单');
  }
}
