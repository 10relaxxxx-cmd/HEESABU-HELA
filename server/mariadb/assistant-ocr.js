import { execFile } from 'node:child_process'
const MAX_BYTES = 2 * 1024 * 1024
const fail = (status,message) => Object.assign(new Error(message), { status })
let busy = false
function dimensions(bytes,mime) {
  if(mime==='image/png') {
    if(bytes.length<33 || bytes.toString('ascii',12,16)!=='IHDR' || bytes.readUInt32BE(8)!==13) return null
    return [bytes.readUInt32BE(16),bytes.readUInt32BE(20)]
  }
  let offset=2
  while(offset+4<=bytes.length) {
    if(bytes[offset++]!==255)return null
    while(bytes[offset]===255)offset++
    const marker=bytes[offset++]; if(marker===0xda || marker===0xd9)return null
    if(offset+2>bytes.length)return null
    const length=bytes.readUInt16BE(offset)
    if(length<2||offset+length>bytes.length)return null
    if([0xc0,0xc1,0xc2].includes(marker)&&length>=8)return [bytes.readUInt16BE(offset+5),bytes.readUInt16BE(offset+3)]
    offset+=length
  }
  return null
}
export function decodeReceiptImage(image, mime) {
  if (!['image/jpeg','image/png'].includes(mime) || typeof image !== 'string' || image.length > Math.ceil(MAX_BYTES/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length % 4 !== 0) throw fail(400,'Choose a JPEG or PNG image up to 2 MB.')
  const bytes=Buffer.from(image,'base64')
  if(bytes.length>MAX_BYTES || bytes.toString('base64')!==image)throw fail(400,'Invalid image.')
  const valid=mime==='image/jpeg'?bytes.length>4&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff:bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  if(!valid)throw fail(400,'Invalid image type.')
  const size=dimensions(bytes,mime)
  if(!size || size.some(n=>n<1||n>5000) || size[0]*size[1]>12_000_000) throw fail(400,'Invalid image dimensions or image is too large.')
  return bytes
}
// Disabled by default; local executable only, no shell, external API or file persistence.
export async function scanReceipt({image,mime,env=process.env,execute=execFile}) {
  if(env.ASSISTANT_OCR_ENABLED!=='1')throw fail(503,'Receipt image scanning is not configured. Paste the receipt text instead.')
  // Production must use a separate, networkless filesystem/PID namespace. Never
  // silently fall back to the application account when the host forbids it.
  const isolated=env.ASSISTANT_OCR_ISOLATION==='bwrap'
  if(env.NODE_ENV==='production' && !isolated)throw fail(503,'Receipt image scanning is not configured for safe isolation. Paste the receipt text instead.')
  const bytes=decodeReceiptImage(image,mime)
  if(busy)throw fail(429,'Receipt scanning is busy. Try again shortly.')
  busy=true
  try {
    const text=await new Promise((resolve,reject)=>{
      const ocrArgs=['stdin','stdout','-l','eng']
      const executable=isolated?'/usr/bin/prlimit':'tesseract'
      const args=isolated?['--as=536870912','--cpu=10','--nofile=64','--fsize=0','--',
        '/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL',
        '--ro-bind','/usr','/usr','--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64',
        '--ro-bind-try','/etc/ld.so.cache','/etc/ld.so.cache',
        '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--chdir','/tmp',
        '--clearenv','--setenv','PATH','/usr/bin:/bin','--setenv','LANG','C.UTF-8',
        '--setenv','OMP_THREAD_LIMIT','1','--','/usr/bin/tesseract',...ocrArgs]:ocrArgs
      const child=execute(executable,args,{timeout:15000,killSignal:'SIGKILL',maxBuffer:64*1024,encoding:'utf8',windowsHide:true,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',OMP_THREAD_LIMIT:'1'}},(error,stdout)=>error?reject(error):resolve(stdout))
      child.stdin.on('error',()=>{})
      child.stdin.end(bytes)
    })
    const ocr=String(text).trim()
    if(!ocr)throw fail(422,'No readable text found. Try a clearer image or paste the text.')
    return {text:ocr.slice(0,3500),truncated:ocr.length>3500}
  }catch(error){if(error?.status)throw error;throw fail(503,'Image scanning failed or timed out. Use a clearer image or paste the text.')}finally{busy=false}
}
