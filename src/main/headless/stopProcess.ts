import { spawn, type ChildProcess } from 'child_process'

/** Only terminate our own child. Keep the launcher alive until taskkill has
 * enumerated its descendants, then await both taskkill and pipe closure. */
export async function stopProcess(child: ChildProcess | null, tree = false): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      reject(new Error('Timed out stopping worker ' + child.pid))
    }, 8000)
  })
  try {
    let command = Promise.resolve()
    if (tree && process.platform === 'win32' && child.pid) {
      command = new Promise<void>((resolve, reject) => {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true, stdio: 'ignore'
        })
        killer.once('error', reject)
        killer.once('close', code => code === 0 ? resolve() : reject(new Error('taskkill exited with ' + code)))
      }).catch(async error => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
        await closed
        throw error
      })
    } else child.kill()
    await Promise.race([Promise.all([closed, command]), deadline])
  } finally {
    clearTimeout(timer)
  }
}
