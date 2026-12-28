import test from 'node:test'
import assert from 'node:assert/strict'
const { DatabaseSync } = await import('node:sqlite').catch(async()=>({DatabaseSync:(await import('better-sqlite3')).default}))
import { classifyInsight, resolveInsight, insightWindow, runInsight } from '../server/mariadb/assistant-insights.js'

const now=new Date('2026-12-28T12:00:00Z')
async function fixture(){
 const fixtureSql=`
 CREATE TABLE businesses(id INTEGER,currency TEXT,timezone TEXT);
 CREATE TABLE branches(id INTEGER,business_id INTEGER,name TEXT,is_active INTEGER);
 CREATE TABLE sales(id INTEGER,business_id INTEGER,branch_id INTEGER,sale_date TEXT,status TEXT,total REAL,tax_amount REAL,amount_paid REAL,outstanding_balance REAL);
 CREATE TABLE sale_items(business_id INTEGER,sale_id INTEGER,product_id INTEGER,product_name TEXT,quantity REAL,cost_price REAL,line_total REAL);
 CREATE TABLE expenses(business_id INTEGER,branch_id INTEGER,expense_date TEXT,amount REAL);
 CREATE TABLE products(id INTEGER,business_id INTEGER,name TEXT,unit TEXT,stock_quantity REAL,min_stock_level REAL,is_active INTEGER);
 CREATE TABLE branch_stock(business_id INTEGER,branch_id INTEGER,product_id INTEGER,quantity REAL);
 INSERT INTO businesses VALUES (1,'KES','Africa/Nairobi'),(2,'KES','Africa/Nairobi');
 INSERT INTO branches VALUES (11,1,'Main',1),(12,1,'West',1),(21,2,'Private',1),(13,1,'Inactive',0);
 INSERT INTO sales VALUES (1,1,11,'2026-12-27 21:00:00.000','completed',116,16,96,20),(2,1,12,'2026-12-28 10:00:00.000','completed',50,0,50,0),(3,1,11,'2026-12-28 21:00:00.000','completed',900,0,900,0),(4,1,11,'2026-12-28 08:00:00.000','voided',500,0,500,0),(5,2,21,'2026-12-28 10:00:00.000','completed',999,0,999,0),(6,1,11,'2026-12-27 20:59:59.999','completed',140,0,140,0);
 INSERT INTO sale_items VALUES(1,1,1,'Flour',2,20,100),(1,2,1,'Flour',1,20,50),(2,1,2,'Private',100,20,999),(1,4,1,'Flour',100,20,500);
 INSERT INTO expenses VALUES (1,11,'2026-12-28',10),(1,12,'2026-12-28',5),(2,21,'2026-12-28',999);
 INSERT INTO products VALUES (1,1,'Flour','packets',2,5,1),(2,2,'Private','pcs',0,10,1),(3,1,'Archived','pcs',0,10,0),(4,1,'Healthy','pcs',15,5,1),(5,1,'Missing branch ledger','pcs',0,5,1);
 INSERT INTO branch_stock VALUES (1,11,1,1),(2,11,2,0),(1,12,4,2);`;
 // Explicit opt-in, never reuse runtime MYSQL_* credentials. Temporary tables
 // are connection-scoped; no existing application tables are read or modified.
 const dbName=process.env.ASSISTANT_REPORT_TEST_DATABASE
 let db,select
 if(dbName!==undefined){
   assert.match(dbName,/^(?:[a-z0-9]+_)?hela_test_[a-z0-9_]+$/i,'Use a dedicated disposable test database')
   const {default:mysql}=await import('mysql2/promise')
   const connection=await mysql.createConnection({host:process.env.ASSISTANT_REPORT_TEST_HOST||'localhost',
     port:Number(process.env.ASSISTANT_REPORT_TEST_PORT||3306),
     user:process.env.ASSISTANT_REPORT_TEST_USER,password:process.env.ASSISTANT_REPORT_TEST_PASSWORD,
     database:dbName,timezone:'Z',dateStrings:true,decimalNumbers:false,multipleStatements:false})
   db={close:()=>connection.end()}
   try{
     const [[version]]=await connection.query('SELECT VERSION() AS version')
     assert.match(version.version,/MariaDB/i,'Test requires MariaDB')
     for(const stmt of fixtureSql.split(';').filter(x=>x.trim())){
       const sql=stmt.replace(/CREATE TABLE /g,'CREATE TEMPORARY TABLE ').replace(/\bREAL\b/g,'DECIMAL(30,10)')
          .replace(/sale_date TEXT/g,'sale_date DATETIME(3)').replace(/expense_date TEXT/g,'expense_date DATE')
       await connection.query(sql)
     }
   }catch(error){await db.close();throw error}
   select=async(sql,params)=>(await connection.execute(sql,params))[0]
 }else{
   db=new DatabaseSync(':memory:');db.exec(fixtureSql)
   select=async(sql,params)=>db.prepare(sql).all(...params)
 }
 const calls=[];const database={select:async(sql,params)=>{assert.match(sql,/^\s*SELECT/i);calls.push({sql,params});return select(sql,params)}};return {db,database,calls};
}
const ask=(f,other)=>runInsight(f.database,{bid:1,role:'owner',period:'today',now,...other});
test('bounded English, Kiswahili and mixed-language intents; unsupported mutations not classified',()=>{
 for(const [q,expected] of [['Nimeuza ngapi leo?','sales'],['faida mwezi huu','profit'],['expenses last 7 days','expenses'],['Restock suggestions','restock'],['Sales forecast','forecast'],['bidhaa zinazouzwa zaidi jana','top_products']])assert.equal(classifyInsight(q).intent,expected)
 for(const q of ['sales today vs yesterday','delete sales today','sales for another shop','add 30 bottles','profit in 2024'])assert.equal(classifyInsight(q),null)
 assert.equal(classifyInsight('sales').period,null)
})
test('business calendar windows honor Nairobi and DST boundaries',()=>{
 assert.deepEqual(insightWindow('today','Africa/Nairobi',now),{from:'2026-12-28',to:'2026-12-28',start:'2026-12-27 21:00:00.000',end:'2026-12-28 21:00:00.000'})
 const w=insightWindow('today','America/New_York',new Date('2026-03-08T12:00:00Z'))
 assert.equal(Date.parse(w.end.replace(' ','T')+'Z')-Date.parse(w.start.replace(' ','T')+'Z'),23*3600000)
 assert.equal(insightWindow('forecast','Africa/Nairobi',now).from,'2026-12-14')
})
test('sales excludes voids and other businesses and honors branch and exact midnight',async t=>{
 const f=await fixture();t.after(()=>f.db.close());const a=await ask(f,{intent:'sales'});assert.match(a.reply,/Completed sales \(including tax\): KES 166/);assert.match(a.reply,/Transactions: 2/);assert.match(a.reply,/Outstanding on these sales: KES 20/)
 assert.match((await ask(f,{intent:'sales',branchId:11})).reply,/KES 116/)
 assert.match((await ask(f,{intent:'sales',period:'yesterday'})).reply,/KES 140/)
})
test('profit, expenses and products use sales tax, cost and tenant joins correctly',async t=>{
 const f=await fixture();t.after(()=>f.db.close());const p=await ask(f,{intent:'profit'});assert.match(p.reply,/Net sales excluding recorded tax: KES 150/);assert.match(p.reply,/Recorded cost of goods: KES 60/);assert.match(p.reply,/Estimated net profit: KES 75/)
 assert.match((await ask(f,{intent:'expenses',branchId:11})).reply,/KES 10/)
 const top=await ask(f,{intent:'top_products'});assert.deepEqual(top.rows,[{Product:'Flour',Quantity:'3','Net line sales':'KES 150'}])
})
test('restock uses configured minimum, not a purchase command; branch only known balances',async t=>{
 const f=await fixture();t.after(()=>f.db.close());const r=await ask(f,{intent:'restock',branchId:11});assert.deepEqual(r.rows,[{Product:'Flour',Unit:'packets',Stock:'1',Minimum:'5','Suggested top-up':'4'}]);assert.match(r.reply,/Nothing has been ordered/)
})
test('forecast is historical baseline, excludes today and refuses no data',async t=>{
 const f=await fixture();t.after(()=>f.db.close());assert.match((await ask(f,{intent:'forecast'})).reply,/next 7 days: KES 70/);assert.match((await ask(f,{intent:'forecast',branchId:12})).reply,/Not enough data/)
})
test('role, branch, and input restrictions precede data disclosure',async t=>{
 const f=await fixture();t.after(()=>f.db.close());await assert.rejects(ask(f,{intent:'sales',role:'inventory_manager'}),{status:403});assert.equal(f.calls.length,0);await assert.rejects(ask(f,{intent:'restock',role:'accountant'}),{status:403});await assert.rejects(ask(f,{intent:'sales',branchId:21}),{status:404});await assert.rejects(ask(f,{intent:'sales',branchId:13}),{status:404});await assert.rejects(ask(f,{intent:'sales',branchId:'11'}),{status:400});assert.match((await ask(f,{intent:'sales',period:null})).reply,/Which period/)
})

test('date-only follow-up applies only to the preceding period-free report',()=>{assert.deepEqual(resolveInsight('jana',[{role:'user',content:'mauzo'}]),{intent:'sales',period:'yesterday'});assert.equal(resolveInsight('today',[{role:'user',content:'Add milk'}]),null);assert.equal(resolveInsight('today',[{role:'user',content:'sales yesterday'}]),null)})
