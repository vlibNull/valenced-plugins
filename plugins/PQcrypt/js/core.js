import { ml_kem768 as kem } from '@noble/post-quantum/ml-kem.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { scryptAsync } from '@noble/hashes/scrypt.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { bytesToHex as hex, hexToBytes as un, concatBytes as cat, randomBytes } from '@noble/hashes/utils.js'

// Hermes may lack TextEncoder
const utf8 = s => Uint8Array.from(unescape(encodeURIComponent(s)), c => c.charCodeAt(0))
const text = b => decodeURIComponent(escape(Array.from(b, c => String.fromCharCode(c)).join('')))

// 15 bits per character, so 1900 characters carry about 3.5 kB
const R = [[0x3400, 6592], [0x4e00, 20992], [0xac00, 11172]]
const toChar = v => { for (const [s, n] of R) { if (v < n) return String.fromCharCode(s + v); v -= n } }
const toVal = c => { let base = 0; const x = c.charCodeAt(0); for (const [s, n] of R) { if (x >= s && x < s + n) return base + x - s; base += n } throw Error('bad character') }
function encode(bytes) {
  let out = '', acc = 0, bits = 0
  for (const b of cat(Uint8Array.of(bytes.length >> 8, bytes.length & 255), bytes)) {
    acc = (acc << 8) | b; bits += 8
    if (bits >= 15) { bits -= 15; out += toChar(acc >> bits); acc &= (1 << bits) - 1 }
  }
  return bits ? out + toChar(acc << (15 - bits)) : out
}
function decode(str) {
  const out = []; let acc = 0, bits = 0
  for (const c of str) {
    acc = (acc << 15) | toVal(c); bits += 15
    while (bits >= 8) { bits -= 8; out.push(acc >> bits); acc &= (1 << bits) - 1 }
  }
  const len = (out[0] << 8) | out[1]
  if (!(len <= out.length - 2)) throw Error('truncated')
  return Uint8Array.from(out.slice(2, 2 + len))
}

export const HEADER = /^🔒1:([0-9a-f]{8}):(\d{1,2})\/(\d{1,2}):(.+)$/
const LIMIT = 1900, MAX = 16
function shard(bytes) {
  const body = encode(bytes), n = Math.ceil(body.length / LIMIT), id = hex(randomBytes(4))
  if (n > MAX) throw Error('message too long')
  return Array.from({ length: n }, (_, i) => `🔒1:${id}:${i + 1}/${n}:${body.slice(i * LIMIT, (i + 1) * LIMIT)}`)
}

export function createState() {
  const x = x25519.utils.randomSecretKey(), k = kem.keygen()
  return { x: hex(x), k: hex(k.secretKey), pub: hex(cat(x25519.getPublicKey(x), k.publicKey)), keys: {}, active: {}, peers: {}, offers: {}, shared: {}, members: {}, chan: {}, stale: {}, answered: {}, autoRequest: true, autoShare: true }
}
const kidOf = key => sha256(key).slice(0, 8)
const fp = pubHex => hex(sha256(un(pubHex))).slice(0, 16)
const addKey = (st, key) => { const id = hex(kidOf(key)); st.keys[id] = hex(key); return id }

function seal(st, kid, type, data, channelId, author) {
  const nonce = randomBytes(24), head = cat(Uint8Array.of(type), un(kid))
  const ct = xchacha20poly1305(un(st.keys[kid]), nonce, cat(head, utf8(`${channelId}|${author}`))).encrypt(data)
  return shard(cat(head, nonce, ct))
}

export function encrypt(st, channelId, me, msg) {
  const kid = st.active[channelId]
  return kid ? seal(st, kid, 0, utf8(msg), channelId, me) : null
}

function pairKey(st, ss, a, b) {
  const dh = x25519.getSharedSecret(un(st.x), un(a === st.pub ? b : a).slice(0, 32))
  return hkdf(sha256, cat(ss, dh), sha256(cat(un(a), un(b))), utf8('pqcrypt pair v1'), 32)
}
function pin(st, user, pub, key) {
  const old = st.peers[user]
  if (old && old.pub !== pub) throw Error(`identity of ${user} CHANGED. Verify, then !enc forget ${user}`)
  st.peers[user] = { pub, kid: addKey(st, key) }
}

export function command(st, channelId, me, line) {
  const [, cmd = 'help', arg] = line.trim().split(/\s+/)
  const need = v => { if (!v) throw Error('nothing to use for that. See !enc help'); return v }
  if (cmd === 'offer') return { send: shard(cat(Uint8Array.of(1), un(st.pub))) }
  if (cmd === 'accept') {
    const pub = need(st.offers[arg]), { cipherText, sharedSecret } = kem.encapsulate(un(pub).slice(32))
    pin(st, arg, pub, pairKey(st, sharedSecret, pub, st.pub))
    return { send: shard(cat(Uint8Array.of(2), un(fp(pub)), un(st.pub), cipherText)), say: 'Paired. Compare safety numbers: !enc verify ' + arg }
  }
  if (cmd === 'verify') {
    const p = need(st.peers[arg]), n = [fp(st.pub), fp(p.pub)].sort().join('')
    return { say: 'Safety number (compare by voice or in person):\n' + n.match(/.{4}/g).join(' ') }
  }
  if (cmd === 'new') { st.active[channelId] = addKey(st, randomBytes(32)); st.chan[st.active[channelId]] = channelId; return { say: 'New channel key. Share it: !enc share <userId>' } }
  if (cmd === 'share') {
    const p = need(st.peers[arg]), kid = need(st.active[channelId])
    if (st.chan[kid] !== channelId) throw Error('this is not a channel key for here')
    st.members[channelId] = [...new Set([...(st.members[channelId] || []), arg])]
    return { send: seal(st, p.kid, 3, un(st.keys[kid]), channelId, me) }
  }
  if (cmd === 'on') { st.active[channelId] = arg ? need(st.peers[arg]).kid : need(st.shared[channelId] || st.active[channelId]); return { say: 'Encryption ON here' } }
  if (cmd === 'off') { delete st.active[channelId]; return { say: 'Encryption OFF here. Messages are now PLAINTEXT' } }
  if (cmd === 'forget') { delete st.peers[arg]; return { say: 'Forgot ' + arg } }
  return { say: '!enc offer | accept <id> | verify <id> | new | share <id> | on [id] | off | forget <id>' }
}

function open(st, raw, channelId, me, author) {
  const type = raw[0]
  if (type === 1) {
    const pub = hex(raw.slice(1))
    if (author === me) return '🔑 You sent a key offer'
    st.offers[author] = pub
    return `🔑 Key offer. To accept: !enc accept ${author}`
  }
  if (type === 2) {
    const pub = hex(raw.slice(9, 9 + 1216))
    if (author === me || hex(raw.slice(1, 9)) !== fp(st.pub)) return '🔑 Key response'
    const ss = kem.decapsulate(raw.slice(1225), un(st.k))
    pin(st, author, pub, pairKey(st, ss, st.pub, pub))
    return `🔑 Paired. Verify: !enc verify ${author}`
  }
  const kid = hex(raw.slice(1, 9))
  if (!st.keys[kid]) st.missing = kid
  if (!st.keys[kid]) return '🔒 Encrypted (you do not have this key)'
  const head = raw.slice(0, 9)
  const data = xchacha20poly1305(un(st.keys[kid]), raw.slice(9, 33), cat(head, utf8(`${channelId}|${author}`))).decrypt(raw.slice(33))
  if (type === 0) return '🔓 ' + text(data)
  if (type === 4) {
    if (author !== me && st.peers[author]?.kid === kid) st.ask = { user: author, kid: hex(data), channelId }
    return '🔑 Key request'
  }
  if (type !== 3) throw Error('unknown type')
  if (author === me) return '🔑 You shared a channel key'
  if (st.peers[author]?.kid !== kid) return '🔑 Key shared with someone else'
  const id = hex(kidOf(data))
  if (!st.keys[id]) { addKey(st, data); st.chan[id] = st.shared[channelId] = channelId && id
    if (!st.stale[id] || !st.active[channelId]) st.active[channelId] = id }
  return '🔑 Channel key received. Encryption is on here'
}

export function receive(st, cache, channelId, me, author, messageId, content) {
  const m = HEADER.exec(content)
  if (!m) return null
  const [, id, i, n, body] = m, total = +n
  if (+i < 1 || +i > total || total > MAX) return null
  const key = `${channelId}|${author}|${id}|${total}`
  const e = cache.get(key) || { parts: [], ids: [] }
  cache.set(key, e)
  const fresh = e.parts[+i - 1] !== body
  e.parts[+i - 1] = body; e.ids[+i - 1] = messageId
  const have = e.parts.filter(Boolean).length
  if (have < total) return { text: `🔒 Waiting for parts (${have}/${total})`, redraw: [] }
  const redraw = fresh && total > 1 ? e.ids.filter(x => x !== messageId) : []
  let out
  st.missing = st.ask = null
  try { out = open(st, decode(e.parts.join('')), channelId, me, author) } catch (err) { out = '⚠️ ' + err.message }
  return { text: +i === 1 ? out : `↳ part ${i}/${total}`, redraw, missing: st.missing, ask: st.ask }
}

export function requestKey(st, channelId, me, peer, kid) {
  return st.peers[peer] ? seal(st, st.peers[peer].kid, 4, un(kid), channelId, me) : null
}
export function answer(st, ask, me) {
  const { user, kid, channelId } = ask
  // only members you shared with, only that channel's own keys
  if (!st.autoShare || !st.members[channelId]?.includes(user) || st.chan[kid] !== channelId) return null
  return seal(st, st.peers[user].kid, 3, un(st.keys[kid]), channelId, me)
}

const stretch = (pw, salt) => scryptAsync(utf8(pw), salt, { N: 2 ** 14, r: 8, p: 1, dkLen: 32 })
export async function makeVault(password) {
  const salt = randomBytes(16)
  return { salt: hex(salt), key: await stretch(password, salt) }
}
export function packVault(st, v) {
  const nonce = randomBytes(24)
  return JSON.stringify({ vault: 1, salt: v.salt, nonce: hex(nonce), ct: hex(xchacha20poly1305(v.key, nonce).encrypt(utf8(JSON.stringify(st)))) })
}
export async function openVault(o, password) {
  const key = await stretch(password, un(o.salt))
  const st = JSON.parse(text(xchacha20poly1305(key, un(o.nonce)).decrypt(un(o.ct))))
  return { st, vault: { salt: o.salt, key } }
}

const b64u = b => btoa(Array.from(b, c => String.fromCharCode(c)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const box = (key, data, aad) => { const n = randomBytes(24); return cat(n, xchacha20poly1305(key, n, utf8(aad)).encrypt(data)) }
const unbox = (key, b, aad) => xchacha20poly1305(key, b.slice(0, 24), utf8(aad)).decrypt(b.slice(24))

export function sealFile(st, channelId, me, name, bytes) {
  const kid = st.active[channelId]
  if (!kid) return null
  const key = un(st.keys[kid])
  let short = Array.from(name)
  while (utf8(short.join('')).length > 96) short.shift() // keeps the extension
  const sealed = 'pq1_' + b64u(cat(un(kid), box(key, utf8(short.join('')), `name|${channelId}|${me}`)))
  return { name: sealed, data: box(key, bytes, `file|${channelId}|${me}|${sealed}`) }
}
export function openName(st, channelId, author, sealed) {
  try {
    if (!sealed.startsWith('pq1_')) return null
    const raw = unb64u(sealed.slice(4)), key = un(st.keys[hex(raw.slice(0, 8))])
    return { key, name: text(unbox(key, raw.slice(8), `name|${channelId}|${author}`)) }
  } catch { return null }
}
export function openFile(st, channelId, author, sealed, data) {
  const n = openName(st, channelId, author, sealed)
  if (!n) throw Error('no key for this file')
  return unbox(n.key, data, `file|${channelId}|${author}|${sealed}`)
}
