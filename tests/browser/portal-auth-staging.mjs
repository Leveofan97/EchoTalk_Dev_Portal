// Run only through the guarded Go staging fixture. Credentials arrive via stdin,
// never command-line arguments, logs, screenshots, HAR files, or disk reports.
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'
import { createHmac } from 'node:crypto'
import { launchBrowser, until, delay, CheckError } from './cdp.mjs'

const API = 'http://127.0.0.1:18443'
const UI = 'http://127.0.0.1:13000'
const LOCAL = 'dev-portal-session', TEMP = 'dev-portal-session-temp'
let stage = 'preflight', phase = '', server, browser, failure = false
const pass = label => console.log(`PASS ${label}`)
const assert = (ok, label) => { if (!ok) throw new CheckError(label) }
function otp(secret, offset = 0) {
  let bits = 0, acc = 0; const bytes = []
  for (const c of secret) { const n = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c); assert(n >= 0, 'TOTP alphabet'); acc = (acc << 5) | n; bits += 5; if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255) } }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset))
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest(); const off = digest[19] & 15
  return String((digest.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0')
}
async function request(path, method, body, token) {
  assert(['/login','/logout','/refresh','/dev/bots'].includes(path), 'unexpected test API path')
  const r = await fetch(API + path, { method, redirect: 'error', signal: AbortSignal.timeout(15000), headers: { ...(body ? {'Content-Type':'application/json'} : {}), ...(token ? {Authorization:`Bearer ${token}`} : {}) }, ...(body ? {body:JSON.stringify(body)} : {}) })
  return {status:r.status, data:await r.json()}
}
async function page() {
  const c = await browser.page()
  let fault, logoutFault, pause, held, heldNetworkId, finished, failed, interceptedError, listStatuses = []
  await c.send('Network.enable')
  await c.send('Network.setCacheDisabled',{cacheDisabled:true})
  c.on('Network.loadingFinished', p => { if (p.requestId === heldNetworkId) finished = true })
  c.on('Network.loadingFailed', p => { if (p.requestId === heldNetworkId) failed = true })
  c.on('Fetch.requestPaused', p => {
    void (async () => {
      const url = new URL(p.request.url)
      const list = url.origin === API && url.pathname === '/dev/bots' && p.request.method === 'GET'
      if (p.responseStatusCode !== undefined || p.responseErrorReason !== undefined) {
        if (list) listStatuses.push(p.responseStatusCode ?? 0)
        if (list && pause && p.responseStatusCode === 200) { pause = false; held = p.requestId; heldNetworkId = p.networkId; finished = false; failed = false; return }
        await c.send(p.responseStatusCode !== undefined ? 'Fetch.continueResponse' : 'Fetch.continueRequest', {requestId:p.requestId}); return
      }
      if (![UI, API].includes(url.origin) && !['data:','blob:'].includes(url.protocol)) {
        await c.send('Fetch.failRequest', {requestId:p.requestId,errorReason:'BlockedByClient'}); return
      }
      if (url.origin === API && url.pathname === '/api/public-bots/2147483647' && p.request.method === 'GET') {
        assert(!Object.keys(p.request.headers).some(k => k.toLowerCase() === 'authorization'), 'public README sent credential')
        const body = {id:2147483647,name:'BH14 fixture',description:'fixture',server_count:0,scopes:[],owner:{id:2147483646,username:'fixture'},readme_md:
          '<img src=x onerror="window.__bh14=1">\n\n[unsafe](javascript:alert(1))\n\n[safe link](https://example.invalid/docs)\n\n![safe image](https://example.invalid/a.png)'}
        await c.send('Fetch.fulfillRequest', {requestId:p.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Access-Control-Allow-Origin',value:UI}],body:Buffer.from(JSON.stringify(body)).toString('base64')}); return
      }
      if (logoutFault && url.origin === API && url.pathname === '/logout' && p.request.method === 'POST') {
        logoutFault = false; await c.send('Fetch.failRequest', {requestId:p.requestId,errorReason:'Failed'}); return
      }
      if (list && fault) {
        const code = fault; fault = null; listStatuses.push(code)
        await c.send('Fetch.fulfillRequest', {requestId:p.requestId,responseCode:code,responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Access-Control-Allow-Origin',value:UI}],body:Buffer.from(JSON.stringify({error:`C214 injected HTTP ${code}`})).toString('base64')}); return
      }
      await c.send('Fetch.continueRequest', {requestId:p.requestId, ...(list ? {interceptResponse:true} : {})})
    })().catch(() => { interceptedError = true })
  })
  await c.send('Fetch.enable', {patterns:[{urlPattern:'*',requestStage:'Request'}]})
  async function evaluate(expression) {
    assert(!interceptedError, 'browser request interception failed')
    const r = await c.send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true})
    if (r.exceptionDetails) throw new CheckError('browser evaluation failed')
    return r.result.value
  }
  const wait = (expr, label) => until(async () => {
    // Runtime context may briefly disappear during real navigation.
    try { return await evaluate(expr) } catch { if (interceptedError) throw new CheckError('interception failed'); return false }
  }, label)
  const click = async (selector, label) => { await wait(`!!document.querySelector(${JSON.stringify(selector)})`, label); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); true`) }
  const button = async (selector, text) => {
    const expr = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getClientRects().length&&!e.disabled)`
    await wait(`!!${expr}`, 'button available'); await evaluate(`${expr}.click(); true`)
  }
  async function input(selector,value) {
    await wait(`!!document.querySelector(${JSON.stringify(selector)})`, 'input available')
    await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}); e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('input',{bubbles:true})); return true})()`)
  }
  async function navigate(path) {
    const before = await evaluate('performance.timeOrigin')
    const same = await evaluate(`location.href===${JSON.stringify(UI+path)}`)
    const r = same ? await c.send('Page.reload',{ignoreCache:true}) : await c.send('Page.navigate',{url:UI+path})
    assert(!r?.errorText,'navigation failed')
    await wait(`performance.timeOrigin!==${before} && document.readyState==='complete' && !!document.querySelector('header.header')`,'page loaded')
  }
  const account = name => wait(`document.querySelector('.user-name')?.textContent.trim()===${JSON.stringify(name)}`,'expected signed-in identity')
  const signedOut = () => wait(`!document.querySelector('.user-name')&&!document.querySelector('.dashboard')&&!document.querySelector('.bots-view')`,'private view removed')
  const hasBot = name => wait(`document.querySelector('main')?.innerText.includes(${JSON.stringify(name)})`,'expected private bot')
  const noBot = async name => assert(!await evaluate(`document.querySelector('main')?.innerText.includes(${JSON.stringify(name)})`),'foreign bot displayed')
  const storage = () => evaluate(`(()=>{let a=localStorage.getItem('${LOCAL}'), b=sessionStorage.getItem('${TEMP}');return {local:a?JSON.parse(a):null,temp:b?JSON.parse(b):null}})()`)
  const noSecrets = async values => assert(await evaluate(`(()=>{const entries=[...Object.values(localStorage),...Object.values(sessionStorage)];return !${JSON.stringify(values)}.some(s=>s&&entries.some(v=>v.includes(s)))})()`),'password or code persisted')
  async function firstFactor(a, remember) {
    await button('.header__actions button','Войти')
    await input('.login-form input[type=email]',a.email); await input('.login-form input[type=password]',a.password)
    await evaluate(`(()=>{let e=document.querySelector('.login-form input[type=checkbox]');if(e.checked!==${remember})e.click();return true})()`)
    await button('.login-form button[type=submit]','Войти')
  }
  async function factor(code, backup=false) {
    if (backup) await button('.twofa-form button','Использовать резервный код')
    await input('.twofa-form input[type=text]',code); await button('.twofa-form button[type=submit]','Подтвердить')
  }
  // Expose input as well: the cancel/retry scenario calls it directly.
  return {evaluate,wait,click,button,input,navigate,account,signedOut,hasBot,noBot,storage,noSecrets,firstFactor,factor,
    logout:()=>button('.header__actions button','Выйти'), bots:()=>click('.header__nav a[href="/bots"]','bots link'), dashboard:()=>click('.header__nav a[href="/dashboard"]','dashboard link'),
    fault:code=>{fault=code}, faultLogout:()=>{logoutFault=true}, statuses:()=>listStatuses.slice(), pause:()=>{pause=true}, held:()=>held,
    release:async()=>{assert(held&&heldNetworkId&&!failed,'paused response was aborted'); const id=held;held=null;await c.send('Fetch.continueResponse',{requestId:id});await until(()=>finished||failed,'paused response completion');assert(finished&&!failed,'paused response did not reach browser')},
  }
}
try {
  assert(process.env.ECHOTALK_PORTAL_BROWSER_STAGING==='1' && process.env.ET_PORTAL_BROWSER, 'guarded staging launcher required')
  let raw=''; for await (const chunk of process.stdin) {raw+=chunk;assert(raw.length<16384,'fixture size')}
  const {a,b}=JSON.parse(raw); raw=''
  for (const u of [a,b]) assert(/^portal-c214-[a-f0-9-]+@echotalk\.invalid$/.test(u.email)&&u.password&&u.name&&u.bot&&Number.isSafeInteger(u.id),'fixture identity')
  assert(a.id!==b.id && b.secret && b.backup, 'fixture separation')
  const ready=await fetch('http://127.0.0.1:19090/readyz',{redirect:'error',signal:AbortSignal.timeout(5000)}); assert(ready.status===204,'staging not ready')
  // Deliberately ignore local dotenv and the production Vite configuration.
  // The actual Vue application and browser CORS are exercised, with no proxy.
  stage='start isolated Vite'; process.env.VITE_HTTP_PROTOCOL='http'; process.env.VITE_API_DOMAIN='127.0.0.1'; process.env.VITE_API_PORT='18443'
  server=await createServer({configFile:false,envFile:false,root:process.cwd(),plugins:[vue()],resolve:{alias:{'@':resolve('src')}},define:{'import.meta.env.VITE_HTTP_PROTOCOL':JSON.stringify('http'),'import.meta.env.VITE_API_DOMAIN':JSON.stringify('127.0.0.1'),'import.meta.env.VITE_API_PORT':JSON.stringify('18443')},server:{host:'127.0.0.1',port:13000,strictPort:true,open:false,hmr:false,headers:{'Cache-Control':'no-store','Content-Security-Policy':`default-src 'self'; connect-src 'self' ${API}; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; object-src 'none'; frame-src 'none'; form-action 'self'; base-uri 'self'`}},logLevel:'silent'})
  await server.listen()
  stage='start isolated Chromium'; browser=await launchBrowser(process.env.ET_PORTAL_BROWSER)
  const p=await page()
  stage='anonymous protected route'; await p.navigate('/bots'); await p.signedOut(); await p.wait("location.pathname==='/'&&location.search.includes('login=1')",'login redirect'); pass(stage)
  stage='public README DOM safety (injected DTO)'; await p.navigate('/explore/2147483647'); await p.wait("!!document.querySelector('.bot-markdown a')",'README rendered')
  assert(await p.evaluate(`(()=>{const root=document.querySelector('.bot-markdown');const a=root.querySelector('a[href="https://example.invalid/docs"]');const img=root.querySelector('img[src="https://example.invalid/a.png"]');return !!a&&a.target==='_blank'&&a.rel.split(/\\s+/).includes('noopener')&&a.rel.split(/\\s+/).includes('noreferrer')&&!!img&&img.referrerPolicy==='no-referrer'&&!root.querySelector('[onerror],[onclick],script,iframe,object,a[href^="javascript:"]')&&root.textContent.includes('<img src=x onerror=')&&!window.__bh14})()`),'README DOM policy')
  pass(stage); await p.navigate('/')
  stage='password login and remembered restore'; await p.firstFactor(a,true); await p.account(a.name); await p.hasBot(a.bot); await p.noBot(b.bot)
  let s=await p.storage(); assert(s.local?.user.id===a.id&&!s.temp,'remember storage'); await p.noSecrets([a.password]); const sid=s.local.sessionId
  await p.navigate('/dashboard'); await p.account(a.name); await p.hasBot(a.bot); s=await p.storage(); assert(s.local?.sessionId===sid,'restore session changed'); pass(stage)
  stage='real browser multi-tab remembered logout'; const tab=await page(); await tab.navigate('/bots'); await tab.account(a.name); await tab.hasBot(a.bot); await tab.logout(); await tab.signedOut(); await p.signedOut(); await p.noBot(a.bot); assert(!(await p.storage()).local,'remembered storage retained'); pass(stage)
  stage='temporary session and actual external revocation'; await p.firstFactor(a,false); await p.account(a.name); await p.hasBot(a.bot); s=await p.storage(); assert(s.temp?.user.id===a.id&&!s.local,'temporary storage'); const old=s.temp.token
  const independent=await page(); await independent.navigate('/bots'); await independent.signedOut(); await p.navigate('/dashboard'); await p.account(a.name); await p.hasBot(a.bot)
  const external=await request('/login','POST',{email:a.email,password:a.password}); assert(external.status===200&&external.data.id===a.id,'external login'); const revoked=await request('/dev/bots','GET',null,old); assert([401,440].includes(revoked.status),'old JWT not revoked')
  await p.bots(); await p.signedOut(); await p.noBot(a.bot); assert(!(await p.storage()).temp,'revoked temporary session persisted'); assert((await request('/logout','POST',null,external.data.token)).status===200,'external session cleanup failed'); pass(stage)
  stage='2FA challenge cancel and reload'
  phase='first factor'
  await p.firstFactor(b,false)
  await p.wait("!!document.querySelector('.twofa-form')",'2FA challenge')
  phase='challenge storage isolation'
  await p.noSecrets([b.password,b.secret,b.backup])
  s=await p.storage()
  assert(!s.local&&!s.temp,'challenge issued browser session')
  phase='cancel challenge'
  await p.button('.twofa-form button','Назад')
  await p.wait("!!document.querySelector('.login-form')",'cancel returns login')
  assert(await p.evaluate("document.querySelector('.login-form input[type=password]').value===''"),'cancel password retained')
  pass('2FA cancel clears first factor')
  phase='reenter first factor'
  // Re-enter both fields explicitly. Cancel must clear the password but may
  // preserve the email; the test does not depend on that UI preference.
  await p.input('.login-form input[type=email]',b.email)
  await p.input('.login-form input[type=password]',b.password)
  await p.button('.login-form button[type=submit]','Войти')
  await p.wait("!!document.querySelector('.twofa-form')",'challenge again')
  await p.noSecrets([b.password,b.secret,b.backup])
  s=await p.storage()
  assert(!s.local&&!s.temp,'retry challenge issued browser session')
  phase='reload challenge'
  await p.navigate('/')
  await p.signedOut()
  assert(!await p.evaluate("!!document.querySelector('.twofa-form')"),'reload restored challenge')
  await p.noSecrets([b.password,b.secret,b.backup])
  s=await p.storage()
  assert(!s.local&&!s.temp,'reload restored browser session')
  phase=''
  pass(stage)
  stage='TOTP invalid retry then valid'; await p.firstFactor(b,true); await p.wait("!!document.querySelector('.twofa-form')",'challenge'); const valid=[-2,-1,0,1,2].map(n=>otp(b.secret,n)); let wrong='000000'; while(valid.includes(wrong))wrong=String(Number(wrong)+1).padStart(6,'0'); await p.factor(wrong); await p.wait("!!document.querySelector('.twofa-form .error-alert')",'bad TOTP error'); await p.signedOut(); await p.factor(otp(b.secret)); await p.account(b.name); await p.hasBot(b.bot); await p.noBot(a.bot); await p.noSecrets([b.password,b.secret,b.backup]); pass(stage)
  stage='403/429/503 preserve browser session (injected transport)'; for(const status of [403,429,503]) {await p.dashboard(); await p.wait("!!document.querySelector('.dashboard')",'dashboard visible'); await p.hasBot(b.bot); p.fault(status); await p.bots(); await p.wait(`document.querySelector('.bots-view .error-text')?.textContent.includes('${status}')`,'HTTP error visible'); await p.account(b.name); assert(p.statuses().includes(status),'fault not exercised');} pass(stage)
  stage='backup code accepted once'; await p.logout(); await p.signedOut(); await p.firstFactor(b,false); await p.wait("!!document.querySelector('.twofa-form')",'backup challenge'); await p.factor(b.backup,true); await p.account(b.name); await p.hasBot(b.bot); await p.noSecrets([b.backup,b.password]); await p.logout(); await p.signedOut(); await p.firstFactor(b,false); await p.wait("!!document.querySelector('.twofa-form')",'backup challenge again'); await p.factor(b.backup,true); await p.wait("!!document.querySelector('.twofa-form .error-alert')",'used code denied'); await p.signedOut(); await p.button('.twofa-form button','Назад'); await p.button('.login-form button','×'); pass(stage)
  stage='late real response A cannot enter account B'; await p.firstFactor(a,true); await p.account(a.name); await p.hasBot(a.bot); await p.dashboard(); await p.wait("!!document.querySelector('.dashboard')",'dashboard visible'); await p.hasBot(a.bot); p.pause(); await p.bots(); await until(()=>!!p.held(),'A response paused'); await p.logout(); await p.signedOut(); await p.firstFactor(b,false); await p.wait("!!document.querySelector('.twofa-form')",'B challenge'); await p.factor(otp(b.secret)); await p.account(b.name); await p.hasBot(b.bot); await p.evaluate(`window.__c214ForeignSeen=false; window.__c214Observer=new MutationObserver(()=>{if(document.querySelector('main')?.innerText.includes(${JSON.stringify(a.bot)}))window.__c214ForeignSeen=true}); window.__c214Observer.observe(document.body,{childList:true,subtree:true,characterData:true}); true`); await p.release(); await delay(750); await p.account(b.name); await p.noBot(a.bot); await p.hasBot(b.bot); assert(await p.evaluate('window.__c214Observer.disconnect(); !window.__c214ForeignSeen'),'foreign data rendered during response release'); pass(stage)
  stage='local-first logout when server request unavailable'; const live=(await p.storage()).temp?.token; assert(live,'missing live session'); p.faultLogout(); await p.logout(); await p.signedOut(); await p.wait("!!document.querySelector('.logout-warning')",'unconfirmed revoke warning'); assert(!(await p.storage()).temp,'local credential not cleared'); assert((await request('/dev/bots','GET',null,live)).status===200,'fault did not preserve actual server session'); assert((await request('/logout','POST',null,live)).status===200,'server cleanup logout failed'); await p.navigate('/bots'); await p.signedOut(); await p.noBot(b.bot); pass(stage)
  console.log('PORTAL_AUTH_BROWSER_STAGING_PASSED')
} catch (error) {
  failure=true
  console.error(`FAIL ${stage}`)
  if(phase) console.error(`FAIL phase ${phase}`)
  // Report only a fixed class, never arbitrary messages, stacks or CDP payloads
  // (which may contain disposable passwords, OTPs, cookies or JWTs).
  if(error instanceof CheckError && /^[A-Za-z0-9 /.():-]{1,100}$/.test(error.message)) {
    console.error(`FAIL check ${error.message.replaceAll(':','')}`)
  } else {
    const kind = error instanceof TypeError ? 'TypeError' : error instanceof ReferenceError ? 'ReferenceError' :
      error instanceof SyntaxError ? 'SyntaxError' : error instanceof RangeError ? 'RangeError' : 'unexpected exception'
    console.error(`FAIL exception ${kind}`)
  }
}
finally {
  try { if(browser) await browser.close() } catch { failure=true; console.error('FAIL browser cleanup') }
  try { if(server) await server.close() } catch { failure=true; console.error('FAIL Vite cleanup') }
}
process.exitCode=failure?1:0
