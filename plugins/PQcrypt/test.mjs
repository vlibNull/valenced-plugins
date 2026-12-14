import assert from 'node:assert'
import { createState, command, encrypt, receive } from './js/core.js'
const A = createState(), B = createState(), cache = new Map()
let n = 0
const deliver = (to, me, from, parts) => { const ids = parts.map(() => 'm' + n++); let r = []; for (let i = parts.length - 1; i >= 0; i--) r[i] = receive(to, cache, 'c', me, from, ids[i], parts[i]); assert(parts.every(p => p.length < 2000)); return receive(to, cache, 'c', me, from, ids[0], parts[0]).text }
const offer = command(A, 'c', 'a', '!enc offer').send
console.log('offer parts', offer.length, deliver(B, 'b', 'a', offer))
const acc = command(B, 'c', 'b', '!enc accept a').send
console.log('accept parts', acc.length, deliver(A, 'a', 'b', acc))
assert.equal(command(A, 'c', 'a', '!enc verify b').say, command(B, 'c', 'b', '!enc verify a').say)
command(A, 'c', 'a', '!enc new')
console.log(deliver(B, 'b', 'a', command(A, 'c', 'a', '!enc share b').send))
const long = 'héllo 🔐 漢 '.repeat(600)
const parts = encrypt(A, 'c', 'a', long)
assert.equal(deliver(B, 'b', 'a', parts), '🔓 ' + long)
assert(deliver(B, 'b', 'mallory', parts).startsWith('⚠️'))
console.log('OK, long message parts:', parts.length)

const { requestKey, answer, makeVault, packVault, openVault, sealFile, openName, openFile } = await import('./js/core.js')
command(A, 'c', 'a', '!enc new') // rotate
const msg = encrypt(A, 'c', 'a', 'after rotation')
const miss = receive(B, cache, 'c', 'b', 'a', 'r1', msg[0]).missing
const req = requestKey(B, 'c', 'b', 'a', miss)
const ask = receive(A, cache, 'c', 'a', 'b', 'r2', req[0]).ask
assert.equal(answer(A, { ...ask, channelId: 'other' }, 'a'), null)
deliver(B, 'b', 'a', answer(A, ask, 'a'))
assert.equal(deliver(B, 'b', 'a', msg), '🔓 after rotation')
const f = sealFile(A, 'c', 'a', 'photo é.png', new Uint8Array([1, 2, 3]))
assert(!f.name.includes('photo'))
assert.equal(openName(B, 'c', 'a', f.name).name, 'photo é.png')
assert.deepEqual([...openFile(B, 'c', 'a', f.name, f.data)], [1, 2, 3])
const v = JSON.parse(packVault(A, await makeVault('correct horse battery')))
assert.equal((await openVault(v, 'correct horse battery')).st.pub, A.pub)
await assert.rejects(openVault(v, 'wrong password'))
console.log('OK: key request, files, vault; sealed name length', f.name.length)
