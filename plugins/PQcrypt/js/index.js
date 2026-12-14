import { instead, before, after } from '@valenced/patcher'
import { getModules, lookupModule } from '@valenced/modules/finders'
import { withName, withProps } from '@valenced/modules/finders/filters'
import * as C from './core'
import { makeBar } from './ui'

// Discord internals below are assumptions, not confirmed against Valenced docs
const find = (...p) => lookupModule(withProps(...p))?.[0]
const STORE = 'pqcrypt.state.v1', MAX_FILE = 8 * 1024 * 1024
const toB64 = b => { let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s) }
const readBytes = async uri => {
  const blob = await (await fetch(uri)).blob()
  if (blob.size > MAX_FILE) throw Error('file is over 8 MB')
  const url = await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(blob) })
  return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), c => c.charCodeAt(0))
}

export default plugin({
  start({ cleanup }) {
    if (!globalThis.crypto?.getRandomValues) return alert('PQCrypt: no secure random source, NOT running')
    const storage = find('getItem', 'setItem', 'removeItem'), users = find('getCurrentUser', 'getUser')
    const dispatcher = find('dispatch', 'subscribe'), actions = find('sendMessage', 'editMessage')
    const React = find('createElement', 'useState'), RN = find('View', 'Text', 'TextInput', 'Modal')
    const fsm = globalThis.nativeModuleProxy?.NativeFileModule ?? globalThis.nativeModuleProxy?.RTNFileManager ?? globalThis.nativeModuleProxy?.DCDFileManager
    if (!storage || !users || !actions) return alert('PQCrypt: Discord modules not found, NOT running')
    const me = () => users.getCurrentUser().id
    const cache = new Map(), asked = new Set(), waiting = new Map(), files = new Map()
    let state = null, vault = null, locked = null, rawSend
    const save = () => state && storage.setItem(STORE, vault ? C.packVault(state, vault) : JSON.stringify(state))
    const need = () => { if (!state) throw Error('locked. Tap the lock bar to unlock') }
    const redraw = (channel_id, id) => setTimeout(() => dispatcher?.dispatch({ type: 'MESSAGE_UPDATE', message: { id, channel_id } }), 0)
    const post = async (channelId, parts) => { for (const content of parts ?? []) await rawSend(channelId, { content, tts: false, invalidEmojis: [], validNonShortcutEmojis: [] }) }
    const ready = Promise.resolve(storage.getItem(STORE)).then(async v => {
      const o = v && JSON.parse(v)
      if (o?.vault) locked = o
      else { state = o || C.createState(); await save() }
    })
    ready.catch(e => alert('PQCrypt: key storage failed, sending is blocked. ' + e.message))

    const api = {
      get state() { return state }, get hasPassword() { return !!(vault || locked) }, files, me,
      async unlock(pw) { const r = await C.openVault(locked, pw); state = r.st; vault = r.vault; locked = null },
      async setPassword(pw) {
        need(); if (pw && pw.length < 10) throw Error('use at least 10 characters')
        vault = pw ? await C.makeVault(pw) : null; await save()
      },
      async lock() { need(); if (!vault) throw Error('set a password first'); await save(); locked = JSON.parse(C.packVault(state, vault)); state = vault = null; cache.clear(); files.clear() },
      async run(channelId, line) {
        need()
        const { send, say } = C.command(state, channelId, me(), line)
        await save(); await post(channelId, send); return say
      },
      set(k, v) { state[k] = v; return save() },
      async openFile(f) {
        need()
        if (!fsm) throw Error('no native file module')
        const bytes = C.openFile(state, f.channelId, f.author, f.sealed, await readBytes(f.url))
        const safe = f.name.replace(/[\/\\\0]/g, '_').replace(/^\.+/, '_')
        return 'file://' + await fsm.writeFile('documents', `pqcrypt/${safe}`, toB64(bytes), 'base64')
      },
    }

    rawSend = actions.sendMessage.bind(actions)
    cleanup(instead(actions, 'sendMessage', async function (args, original) {
      const [channelId, message, ...rest] = args
      rawSend = (c, m) => original.call(actions, c, m)
      try {
        await ready
        const content = message.content ?? ''
        if (/^!enc(\s|$)/.test(content)) { const say = await api.run(channelId, content); if (say) alert(say); return }
        need()
        let result
        for (const part of (content && C.encrypt(state, channelId, me(), content)) || [content])
          result = await original.call(this, channelId, { ...message, content: part }, ...rest)
        return result
      } catch (e) { alert('PQCrypt: NOT sent. ' + e.message) }
    }))

    const oneShot = (channelId, content) => {
      const out = content && !C.HEADER.test(content) && C.encrypt(state, channelId, me(), content)
      if (!out) return content
      if (out.length > 1) throw Error('text is too long here')
      return out[0]
    }
    cleanup(instead(actions, 'editMessage', async function (args, original) {
      const [channelId, messageId, message] = args
      try { await ready; need(); return original.call(this, channelId, messageId, { ...message, content: oneShot(channelId, message.content) }) }
      catch (e) { alert('PQCrypt: edit NOT sent. ' + e.message) }
    }))

    getModules(withProps('uploadFiles'), up => {
      cleanup(instead(up, 'uploadFiles', async function (args, original) {
        await ready; need()
        const o = args[0]
        if (o?.parsedMessage) args[0] = { ...o, parsedMessage: { ...o.parsedMessage, content: oneShot(o.channelId, o.parsedMessage.content) } }
        return original.apply(this, args)
      }))
    })
    getModules(withProps('CloudUpload'), m => {
      cleanup(instead(m.CloudUpload.prototype, 'reactNativeCompressAndExtractData', async function (args, original) {
        const result = await original.apply(this, args)
        try {
          await ready; need()
          if (!state.active[this.channelId]) return result
          if (!fsm) throw Error('no native file module')
          const uri = this.item?.uri ?? this.item?.originalUri
          const f = C.sealFile(state, this.channelId, me(), this.filename ?? this.item?.filename ?? 'file', await readBytes(uri))
          const path = 'file://' + await fsm.writeFile('cache', `pqcrypt/${f.name.slice(-32)}`, toB64(f.data), 'base64')
          this.item = { ...this.item, uri: path, originalUri: path, filename: f.name, mimeType: '' }
          Object.assign(this, { filename: f.name, mimeType: '', isImage: false, isVideo: false })
          this.preCompressionSize = this.postCompressionSize = f.data.length
          return result
        } catch (e) { alert('PQCrypt: file NOT sent. ' + e.message); throw e }
      }))
    })

    const view = m => {
      const out = { ...m }
      let changed = false
      if (m.content?.startsWith('🔒1:')) {
        const before_ = JSON.stringify([state.keys, state.peers, state.offers])
        const r = C.receive(state, cache, m.channel_id, me(), m.author.id, m.id, m.content)
        if (r) {
          out.content = r.text; changed = true
          r.redraw.forEach(id => redraw(m.channel_id, id))
          if (r.missing) {
            (waiting.get(r.missing) ?? waiting.set(r.missing, new Set()).get(r.missing)).add(m.id)
            const tag = r.missing + m.channel_id
            if (state.autoRequest && !asked.has(tag) && m.author.id !== me()) {
              asked.add(tag)
              if (Date.now() - (Number(m.id) / 4194304 + 1420070400000) > 300000) state.stale[r.missing] = true
              post(m.channel_id, C.requestKey(state, m.channel_id, me(), m.author.id, r.missing)).catch(() => asked.delete(tag))
            }
          }
          if (before_ !== JSON.stringify([state.keys, state.peers, state.offers])) {
            save()
            for (const [kid, ids] of waiting) if (state.keys[kid]) { waiting.delete(kid); ids.forEach(id => redraw(m.channel_id, id)) }
          }
        }
      }
      for (const a of m.attachments ?? []) {
        const n = C.openName(state, m.channel_id, m.author.id, a.filename)
        if (!n) continue
        files.set(a.id, { channelId: m.channel_id, author: m.author.id, sealed: a.filename, name: n.name, url: a.url })
        out.content = `${out.content ?? ''}\n📎 ${n.name} (open from the lock bar)`; changed = true
      }
      return changed ? Object.assign(Object.create(Object.getPrototypeOf(m)), m, { content: out.content }) : m
    }
    getModules(withName('RowManager'), RowManager => {
      cleanup(before(RowManager.prototype, 'generate', args => {
        const m = args[0]?.message
        return state && m ? [{ ...args[0], message: view(m) }, ...args.slice(1)] : args
      }))
    })

    // answer fresh key requests even when the channel is not on screen
    const onCreate = async ({ message: m, channelId, optimistic }) => {
      if (!state || optimistic || !m?.content?.startsWith('🔒1:') || state.answered[m.id]) return
      const r = C.receive(state, cache, channelId, me(), m.author.id, m.id, m.content)
      const reply = r?.ask && C.answer(state, r.ask, me())
      if (reply) { state.answered[m.id] = 1; await save(); await post(channelId, reply) }
    }
    dispatcher?.subscribe('MESSAGE_CREATE', onCreate)
    cleanup(() => dispatcher?.unsubscribe('MESSAGE_CREATE', onCreate))

    if (!React || !RN) return alert('PQCrypt: UI modules not found, use !enc commands')
    const Bar = makeBar(React, RN, api, ready)
    getModules(withName('ChatInputGuardWrapper'), mod => {
      cleanup(after(mod, 'default', tree => React.createElement(RN.View, null, React.createElement(Bar, { channelId: find('getChannelId', 'getVoiceChannelId')?.getChannelId() }), tree)))
    })
  },
})
