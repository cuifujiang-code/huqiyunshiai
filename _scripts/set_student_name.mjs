import { updateOwnProfile } from '/var/teacher-api/server/teacher/studentSelfService.js'
const uid = 'd0000001-0001-4001-8001-000000000001'
const p = await updateOwnProfile(uid, { name: '李小明', grade: '高三' })
console.log('UPDATED', p.name)
process.exit(0)
