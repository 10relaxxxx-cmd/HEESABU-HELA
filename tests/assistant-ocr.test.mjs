import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { decodeReceiptImage, scanReceipt } from '../server/mariadb/assistant-ocr.js'
const jpeg=Buffer.from([255,216,255,192,0,8,8,0,100,0,100,1,255,217]).toString('base64')
test('OCR remains disabled until configured; rejects non-image, large and invalid payloads',async()=>{
 await assert.rejects(scanReceipt({image:jpeg,mime:'image/jpeg',env:{}}),{status:503})
 for(const [image,mime] of [['abcdef','image/png'],[jpeg,'image/svg+xml'],['A'.repeat(3*1024*1024),'image/jpeg'],[jpeg,'image/png']]) assert.throws(()=>decodeReceiptImage(image,mime),{status:400})
})
test('OCR executes fixed local binary, accepts only bytes and returns bounded text without saving',async()=>{
 const execute=(name,args,options,cb)=>{assert.equal(name,'tesseract');assert.deepEqual(args,['stdin','stdout','-l','eng']);assert.equal(options.timeout,15000);const stdin=new EventEmitter();stdin.end=bytes=>{assert.equal(bytes.toString('base64'),jpeg);queueMicrotask(()=>cb(null,' Bread 40 x 2\nTotal 80 '))};return{stdin}}
 const r=await scanReceipt({image:jpeg,mime:'image/jpeg',env:{ASSISTANT_OCR_ENABLED:'1'},execute});assert.deepEqual(r,{text:'Bread 40 x 2\nTotal 80',truncated:false})
})

test('production requires isolation and never falls back to an unrestricted executable',async()=>{
 const env={NODE_ENV:'production',ASSISTANT_OCR_ENABLED:'1'}
 await assert.rejects(scanReceipt({image:jpeg,mime:'image/jpeg',env,execute:()=>assert.fail('must not execute')}),{status:503})
 let starts=0
 const execute=(name,args,options,cb)=>{
  starts++;assert.equal(name,'/usr/bin/prlimit')
  for(const flag of ['--as=536870912','--cpu=10','--unshare-all','--die-with-parent','--clearenv','--cap-drop','/usr/bin/tesseract'])assert.ok(args.includes(flag))
  assert.equal(args.includes('/home'),false);assert.equal(options.killSignal,'SIGKILL')
  assert.deepEqual(Object.keys(options.env).sort(),['LANG','OMP_THREAD_LIMIT','PATH'])
  const stdin=new EventEmitter();stdin.end=()=>queueMicrotask(()=>cb(new Error('namespace unavailable')));return{stdin}
 }
 await assert.rejects(scanReceipt({image:jpeg,mime:'image/jpeg',env:{...env,ASSISTANT_OCR_ISOLATION:'bwrap'},execute}),{status:503})
 assert.equal(starts,1)
})
