import * as s from './server/agent/agentTaskStore.js'
try {
  const r = await s.listTasks('459c4cdf-0f8c-48c1-a012-40863b1cfa57', { limit: 3 })
  console.log('OK', r.length)
} catch (e) { console.log('ERR', e.message); console.log(e.stack?.slice(0, 800)) }
process.exit(0)
