import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Profile } from '../shared/types'
import { sampleIds } from '../shared/api'

export const samples: Profile[] = sampleIds.map((id, i) => ({
  id,
  name: i ? '同步目标库' : '零售示例库',
  database: i ? 'replica' : 'retail',
  group: '本地示例',
  kind: 'sqlite',
  user: '',
  port: 0,
  host: '',
  tls: false,
}))
export const demoPath = (dir: string, id: string) => join(dir, id + '.sqlite')

export function seed(dir: string) {
  for (const sample of samples) {
    const file = demoPath(dir, sample.id)
    if (existsSync(file)) continue
    const db = new DatabaseSync(file)
    const replica = sample.id === sampleIds[1]
    try {
      db.exec(`BEGIN;
       CREATE TABLE orders (
        id INTEGER PRIMARY KEY, order_no TEXT NOT NULL, customer TEXT NOT NULL,
        city TEXT, channel TEXT, amount REAL NOT NULL, status TEXT, created_at TEXT
       );
       CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT${replica ? '' : ', tier TEXT'});
     `)
      const people = [
        '林知远',
        '刘思雨',
        '陈安',
        '张晓瑜',
        '吴承泽',
        '许宁',
        '陆一鸣',
        '沈嘉言',
        '顾念',
        '周野',
        '赵晨',
        '宋岚',
        '程瑞',
        '彭子轩',
        '徐云舒',
        '温语',
      ]
      const cities = ['杭州', '上海', '深圳', '成都', '北京', '南京', '厦门', '苏州']
      const channels = ['小程序', '线下门店', '天猫', '京东', '官网']
      const states = ['已完成', '配送中', '已完成', '待付款', '已完成', '已退款', '配送中', '已完成']
      const insert = db.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?)')
      const customer = db.prepare(
        replica ? 'INSERT INTO customers VALUES(?,?,?)' : 'INSERT INTO customers VALUES(?,?,?,?)',
      )
      people.forEach((name, i) =>
        customer.run(i + 1, name, cities[i % 8], ...(replica ? [] : [i % 3 ? '普通' : '金卡'])),
      )
      for (let i = 0; i < (replica ? 8 : 128); i++) {
        const n = (i * 7) % 16
        insert.run(
          128 - i,
          'SP-' + (2608128 - i),
          people[n],
          cities[n % 8],
          channels[i % 5],
          [329.9, 1288, 89, 459.5, 2156, 168.8, 599, 239, 1069, 79.9, 638.5][i % 11],
          replica && i === 0 ? '待付款' : states[i % 8],
          new Date(Date.UTC(2026, 7, 18, 16, 42, 15) - i * 2538000)
            .toISOString()
            .slice(0, 19)
            .replace('T', ' '),
        )
      }
      if (!replica) {
        db.exec(`
         CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, price REAL, stock INTEGER);
         INSERT INTO products VALUES (1,'机械键盘',529,220),(2,'无线耳机',329.9,68),(3,'显示器支架',149,125),(4,'桌面音箱',459.5,32);
         CREATE TABLE shipments (id INTEGER PRIMARY KEY, order_id INTEGER, carrier TEXT, dispatched_at TEXT);
         INSERT INTO shipments SELECT id,id, CASE id%2 WHEN 1 THEN '顺丰' ELSE '京东物流' END,created_at FROM orders WHERE status IN ('配送中','已完成');
         CREATE TABLE stores (id INTEGER PRIMARY KEY, city TEXT, name TEXT);
         INSERT INTO stores VALUES (1,'杭州','西湖店'),(2,'上海','静安店'),(3,'深圳','南山店'),(4,'成都','高新店');
         CREATE VIEW city_sales AS SELECT city,COUNT(*) AS orders, ROUND(SUM(amount),2) AS revenue FROM orders WHERE status='已完成' GROUP BY city;
       `)
      }
      db.exec('COMMIT')
    } finally {
      db.close()
    }
  }
}
