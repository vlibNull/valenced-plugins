export function makeBar(React, RN, api, ready) {
  const h = React.createElement, { View, Text, TextInput, Modal, ScrollView, Pressable, Switch, Image } = RN
  const white = { color: '#f2f3f5' }
  const Button = (label, onPress) => h(Pressable, { key: label, onPress, style: { backgroundColor: '#4752c4', borderRadius: 8, padding: 10, marginVertical: 4 } }, h(Text, { style: white }, label))
  const Input = (value, set, placeholder, secret) => h(TextInput, { value, onChangeText: set, placeholder, placeholderTextColor: '#888', secureTextEntry: secret, autoCapitalize: 'none', autoCorrect: false, style: { ...white, borderWidth: 1, borderColor: '#555', borderRadius: 8, padding: 8, marginVertical: 4 } })

  return function Bar({ channelId }) {
    const [open, setOpen] = React.useState(false)
    const [pw, setPw] = React.useState('')
    const [user, setUser] = React.useState('')
    const [note, setNote] = React.useState('')
    const [image, setImage] = React.useState(null)
    const [, tick] = React.useState(0)
    React.useEffect(() => { ready.then(() => tick(n => n + 1)) }, [])
    const st = api.state
    const act = fn => async () => {
      setNote('Working…')
      try { setNote((await fn()) || 'Done') } catch (e) { setNote(e.message) }
      tick(n => n + 1)
    }
    const cmd = line => act(() => api.run(channelId, '!enc ' + line))
    const label = !st ? '🔒 PQCrypt locked' : st.active[channelId] ? '🔐 Encrypting here' : '⚠️ PLAINTEXT here'

    let body
    if (!st) body = [Input(pw, setPw, 'Password', true), Button('Unlock', act(async () => { await api.unlock(pw); setPw('') }))]
    else body = [
      st.active[channelId] ? Button('Turn encryption off', cmd('off')) : Button('Turn on (channel key)', cmd('on')),
      Button('New / rotate channel key', cmd('new')),
      Button('Send pairing offer', cmd('offer')),
      Input(user, setUser, 'User ID'),
      ...Object.keys(st.offers).filter(id => !st.peers[id]).map(id => Button('Accept offer from ' + id, cmd('accept ' + id))),
      Button('Accept offer', cmd('accept ' + user)),
      Button('Show safety number', cmd('verify ' + user)),
      Button('Share channel key', cmd('share ' + user)),
      Button('Encrypt to this user (DM)', cmd('on ' + user)),
      Button('Remove from channel members', act(() => { api.set('members', { ...st.members, [channelId]: (st.members[channelId] || []).filter(x => x !== user) }) })),
      Button('Forget user', cmd('forget ' + user)),
      ...['autoRequest', 'autoShare'].map(k => h(View, { key: k, style: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' } },
        h(Text, { style: white }, k === 'autoRequest' ? 'Request missing keys' : 'Answer members’ key requests'),
        h(Switch, { value: st[k], onValueChange: v => act(() => api.set(k, v))() }))),
      ...[...api.files].filter(([, f]) => f.channelId === channelId).map(([id, f]) => h(View, { key: id }, Button('Decrypt ' + f.name, act(async () => {
        const path = await api.openFile(f)
        if (/\.(png|jpe?g|gif|webp)$/i.test(f.name)) setImage(path)
        return 'Saved unencrypted to ' + path
      })))),
      image && h(Image, { key: 'img', source: { uri: image }, resizeMode: 'contain', style: { height: 240 } }),
      Input(pw, setPw, api.hasPassword ? 'New password (blank removes)' : 'Set a password', true),
      Button('Save password', act(async () => { await api.setPassword(pw); setPw('') })),
      api.hasPassword && Button('Lock now', act(() => api.lock())),
    ]

    return h(View, null,
      h(Pressable, { onPress: () => setOpen(true), style: { padding: 4, alignItems: 'center' } }, h(Text, { style: { color: '#949ba4' } }, label)),
      h(Modal, { visible: open, animationType: 'slide', onRequestClose: () => setOpen(false) },
        h(ScrollView, { style: { backgroundColor: '#1e1f22' }, contentContainerStyle: { padding: 16, paddingTop: 48 } },
          Button('Close', () => { setOpen(false); setImage(null) }),
          h(Text, { style: { ...white, marginVertical: 8 }, selectable: true }, note),
          ...body)))
  }
}
