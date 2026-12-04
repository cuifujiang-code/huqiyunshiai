import { createSession } from '/var/teacher-api/server/authLocal.js'

const uid = 'd0000001-0001-4001-8001-000000000001'
const token = await createSession(uid)
console.log(token)
process.exit(0)
