import path from 'node:path'; import {fileURLToPath} from 'node:url'; import {createRequire} from 'node:module'
const __dirname=path.dirname(fileURLToPath(import.meta.url)); const require=createRequire(import.meta.url)
const puppeteer=require(path.join(__dirname,'../../teacher-api/node_modules/puppeteer'))
const TOKEN=process.env.LIVE_TOKEN
const b=await puppeteer.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--no-sandbox','--ignore-certificate-errors']})
const p=await b.newPage(); await p.goto('https://huqiyunshiai.online/',{waitUntil:'domcontentloaded'});
await p.evaluate(t=>localStorage.setItem('huaqi.auth.token',t),TOKEN)
await p.goto('https://huqiyunshiai.online/teacher/handout-studio',{waitUntil:'networkidle2',timeout:90000})
await new Promise(r=>setTimeout(r,3000))
const out=await p.evaluate(async()=>{
 const imgs=[...document.querySelectorAll('.dynamic-3d-card img')];
 const rs=[]; for(const im of imgs){const r=await fetch(im.src); rs.push({src:im.src.slice(0,120),status:r.status,type:r.headers.get('content-type')})}
 return {count:imgs.length,rs}
})
console.log(JSON.stringify(out,null,2)); await b.close()
