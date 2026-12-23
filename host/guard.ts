// The CLI has its own process group for cancellation. IPC closes if the writer dies.
const group = Number(process.argv[2])
if (!process.send || !Number.isSafeInteger(group) || group <= 1) process.exit(1)
process.on('disconnect', () => {
  try { process.kill(-group, 'SIGKILL') } catch { /* Already exited. */ }
})
process.send('ready')
