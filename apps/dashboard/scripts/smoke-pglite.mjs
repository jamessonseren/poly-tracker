import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.ready;
await db.exec('create table t(x int)');
await db.query('insert into t values ($1)', [7]);
console.log('row', await db.query('select * from t'));
await db.transaction(async (tx) => {
  await tx.query('insert into t values ($1)', [8]);
});
console.log('all', await db.query('select * from t order by x'));
await db.close();
console.log('ok');
