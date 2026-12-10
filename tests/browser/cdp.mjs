import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export class CheckError extends Error {}
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
export async function until(fn, label, timeout = 20000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await delay(100)
  }
  throw new CheckError(label)
}
export async function connect(url) {
  const ws = new WebSocket(url)
  const pending = new Map(), listeners = new Map()
  let id = 0
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new CheckError('CDP connection timeout')) }, 5000)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new CheckError('CDP connection failed')) }, { once: true })
  })
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data)
    if (m.id) {
      const p = pending.get(m.id)
      if (!p) return
      pending.delete(m.id); clearTimeout(p.timer)
      if (m.error) p.reject(new CheckError(`CDP command failed: ${p.method}`))
      else p.resolve(m.result)
    } else for (const fn of listeners.get(m.method) ?? []) fn(m.params)
  })
  ws.addEventListener('close', () => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new CheckError('CDP closed')) }
    pending.clear()
  })
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const n = ++id
        const timer = setTimeout(() => { pending.delete(n); reject(new CheckError(`CDP timeout: ${method}`)) }, 10000)
        pending.set(n, { resolve, reject, timer, method })
        try { ws.send(JSON.stringify({ id: n, method, params })) }
        catch { clearTimeout(timer); pending.delete(n); reject(new CheckError(`CDP send failed: ${method}`)) }
      })
    },
    on(method, fn) { const list = listeners.get(method) ?? []; list.push(fn); listeners.set(method, list) },
    close() { ws.close() },
  }
}
export async function launchBrowser(executable, extraArgs = []) {
  const dir = await mkdtemp(join(tmpdir(), 'echotalk-c214-'))
  const child = spawn(executable, [
    '--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-extensions', '--no-proxy-server', '--disable-features=OptimizationHints,MediaRouter',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--window-size=1440,1000',
    ...extraArgs, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  let failed = false, root, port
  child.on('error', () => { failed = true })
  const pages = []
  async function close() {
    for (const p of pages) p.close()
    if (root) { try { await root.send('Browser.close') } catch { /* closing connection is expected */ } root.close() }
    if (child.exitCode === null && child.signalCode === null) {
      try { await until(() => child.exitCode !== null || child.signalCode !== null, 'browser exit', 3000) } catch { child.kill() }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  try {
    let info
    await until(async () => {
      if (failed || child.exitCode !== null) throw new CheckError('Chromium did not start')
      try { info = (await readFile(join(dir, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/); return info.length === 2 } catch { return false }
    }, 'Chromium debugging port', 15000)
    port = Number(info[0])
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^\/devtools\/browser\/[\w-]+$/.test(info[1])) throw new CheckError('invalid browser port')
    root = await connect(`ws://127.0.0.1:${port}${info[1]}`)
    return {
      async page() {
        const { targetId } = await root.send('Target.createTarget', { url: 'about:blank' })
        if (!/^[\w-]+$/.test(targetId)) throw new CheckError('invalid target')
        const c = await connect(`ws://127.0.0.1:${port}/devtools/page/${targetId}`)
        pages.push(c)
        await c.send('Page.enable')
        await c.send('Runtime.enable')
        return c
      }, close,
    }
  } catch (e) { await close(); throw e }
}
