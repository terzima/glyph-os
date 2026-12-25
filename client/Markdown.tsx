import { memo, useMemo, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Linking, Platform, ScrollView, Text, View } from 'react-native'
import { lexer, type MarkedToken, type Token, type Tokens } from 'marked'
import { copyText } from './platformClipboard'
import { Txt, useColors } from './ui'

const SIZE = 15
// Emphasis parsing is quadratic on hostile input, and very deep nesting overflows the stack.
const MAX_LENGTH = 40_000
const MAX_DEPTH = 8

const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' })
const web = Platform.OS === 'web'

/** React Native Web turns these into elements. React Native has no matching roles. */
const semantic = (role: string, level?: number): object => (web ? { role, 'aria-level': level } : {})

/** Undefined where an ordinary anchor works. The Mac windows refuse to leave the host, so links there are copied. */
const openLink = !web ? (url: string) => Linking.openURL(url)
  : 'isTauri' in globalThis ? () => Promise.reject(Error('Blocked by the window')) : undefined

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00a0' }
// The lexer leaves entities for an HTML renderer to resolve.
const decode = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (raw, decimal, hex, name) => {
  if (name) return entities[name] ?? raw
  const code = decimal ? Number(decimal) : parseInt(hex, 16)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw
})

const safeUrl = (href: string) => (/^(https?:\/\/|mailto:)[^\s\\\p{Cc}]+$/iu.test(href) ? href : undefined)

function parse(text: string): Token[] | undefined {
  if (text.length > MAX_LENGTH || (text.match(/[*_~]/g)?.length ?? 0) > 1500) return
  try {
    const tokens = lexer(text)
    // A reply holding only link definitions would otherwise look empty.
    return tokens.some((token) => token.type !== 'space' && token.type !== 'def') ? tokens : undefined
  } catch {
    return
  }
}

const plain = (tokens: Token[]): string => tokens.map((token) => ('tokens' in token && token.tokens ? plain(token.tokens) : 'text' in token ? token.text : ' ')).join('')

/**
 * Formats untrusted Markdown with native text and views. HTML stays literal, images become links and nothing loads
 * until a person opens it.
 */
export const Markdown = memo(function Markdown({ text, testID }: { text: string; testID?: string }) {
  const colors = useColors()
  const [note, setNote] = useState('')
  const tokens = useMemo(() => parse(text), [text])
  if (!tokens) return <Txt selectable size={SIZE} testID={testID}>{text}</Txt>

  const open = async (url: string) => {
    let words = ''
    try {
      await openLink?.(url)
    } catch {
      words = await copyText(url).then(() => 'Link copied. Paste it into your browser.', () => `Couldn’t open or copy ${url}`)
    }
    setNote(words)
    // iOS has no live regions.
    if (words && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(words)
  }

  const link = (key: number, href: string, label: ReactNode, shown: string) => {
    const target = decode(href)
    const url = safeUrl(target)
    // Keep a refused or local target readable instead of hiding where it pointed.
    if (!url) return <Text key={key}>{label}{target && target !== shown ? <Text style={{ color: colors.muted }}> ({target})</Text> : null}</Text>
    const anchor: object = web ? { href: url, hrefAttrs: { rel: 'noopener noreferrer', target: url.startsWith('http') ? '_blank' : undefined } } : { role: 'link' }
    return (
      <Text key={key} {...anchor} style={{ color: colors.accent, textDecorationLine: 'underline' }}
        onPress={openLink && ((event) => { event.preventDefault(); void open(url) })}>
        {label}
      </Text>
    )
  }

  const inline = (children: Token[] | undefined, depth: number): ReactNode => children?.map((child, key) => {
    const token = child as MarkedToken
    if (depth > MAX_DEPTH) return token.raw
    switch (token.type) {
      case 'strong': return <Text key={key} {...semantic('strong')} style={{ fontWeight: '700' }}>{inline(token.tokens, depth + 1)}</Text>
      case 'em': return <Text key={key} {...semantic('emphasis')} style={{ fontStyle: 'italic' }}>{inline(token.tokens, depth + 1)}</Text>
      case 'del': return <Text key={key} {...semantic('deletion')} style={{ textDecorationLine: 'line-through' }}>{inline(token.tokens, depth + 1)}</Text>
      case 'codespan': return <Text key={key} {...semantic('code')} style={{ fontFamily: mono, fontSize: SIZE - 2, backgroundColor: colors.soft }}>{token.text}</Text>
      case 'link': return link(key, token.href, inline(token.tokens, depth + 1), decode(token.text))
      case 'image': return link(key, token.href, `Image: ${decode(token.text) || 'untitled'}`, '')
      case 'br': return '\n'
      case 'html': return /^<br\s*\/?>$/i.test(token.text) ? '\n' : token.text
      case 'escape': return token.text
      case 'text': return token.tokens ? inline(token.tokens, depth + 1) : decode(token.text)
      case 'checkbox': return null
      default: return token.raw
    }
  })

  const list = (token: Tokens.List, key: number, depth: number) => {
    const first = Number(token.start) || (token.start === 0 ? 0 : 1)
    const width = token.ordered ? String(first + token.items.length - 1).length * 9 + 9 : 16
    return (
      <View key={key} role="list" style={{ gap: token.loose ? 8 : 4 }}>
        {token.items.map((item, index) => (
          <View key={index} role="listitem" style={{ flexDirection: 'row', gap: 6 }}>
            <Txt size={SIZE} tone="muted" aria-label={item.task ? (item.checked ? 'Done' : 'To do') : undefined} style={{ minWidth: width, textAlign: token.ordered ? 'right' : 'center' }}>
              {item.task ? (item.checked ? '☑' : '☐') : token.ordered ? `${first + index}.` : '•'}
            </Txt>
            <View style={{ flexShrink: 1, minWidth: 0, gap: token.loose ? 8 : 4 }}>{blocks(item.tokens, depth + 1)}</View>
          </View>
        ))}
      </View>
    )
  }

  const table = (token: Tokens.Table, key: number, depth: number) => {
    const rows = [token.header, ...token.rows]
    // React Native has no table layout, so columns share a width estimated from their longest cell.
    const widths = token.header.map((_, column) => Math.min(240, Math.max(64, 26 + 8 * Math.max(...rows.map((row) => plain(row[column]?.tokens ?? []).length)))))
    return (
      <ScrollView key={key} horizontal style={{ flexGrow: 0, alignSelf: 'flex-start', maxWidth: '100%', borderWidth: 1, borderColor: colors.line, borderRadius: 10 }}>
        <View role="table">
          {rows.map((row, index) => (
            <View key={index} role="row" style={{ flexDirection: 'row', borderTopWidth: index ? 1 : 0, borderColor: colors.line, backgroundColor: index ? undefined : colors.soft }}>
              {row.map((cell, column) => (
                <View key={column} role={index ? 'cell' : 'columnheader'} style={{ width: widths[column], paddingHorizontal: 11, paddingVertical: 7 }}>
                  <Txt selectable size={14} weight={index ? '400' : '600'} style={{ textAlign: cell.align ?? 'left' }}>{inline(cell.tokens, depth + 1)}</Txt>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    )
  }

  const blocks = (children: Token[], depth: number): ReactNode => children.map((child, key) => {
    const token = child as MarkedToken
    const body = (content: ReactNode) => <Txt key={key} selectable size={SIZE}>{content}</Txt>
    if (depth > MAX_DEPTH) return body(token.raw)
    switch (token.type) {
      case 'space': case 'def': case 'checkbox': return null
      case 'heading': return (
        <Txt key={key} selectable role="heading" {...semantic('heading', token.depth)} size={[21, 18, 16][token.depth - 1] ?? SIZE} weight="700" style={{ marginTop: key ? 6 : 0 }}>
          {inline(token.tokens, depth + 1)}
        </Txt>
      )
      case 'paragraph': return body(inline(token.tokens, depth + 1))
      case 'text': return body(token.tokens ? inline(token.tokens, depth + 1) : decode(token.text))
      case 'list': return list(token, key, depth)
      case 'table': return table(token, key, depth)
      case 'blockquote': return (
        <View key={key} {...semantic('blockquote')} style={{ borderLeftWidth: 3, borderColor: colors.accent, paddingLeft: 12, gap: 8 }}>{blocks(token.tokens, depth + 1)}</View>
      )
      case 'code': return (
        <View key={key} style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 10, backgroundColor: colors.base, overflow: 'hidden' }}>
          {token.lang ? <Txt size={12} tone="muted" style={{ paddingHorizontal: 12, paddingTop: 7 }}>{token.lang}</Txt> : null}
          <ScrollView horizontal style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 9 }}>
            <Txt selectable size={13} {...semantic('code')} style={{ fontFamily: mono, flexShrink: 0 }}>{token.text}</Txt>
          </ScrollView>
        </View>
      )
      case 'hr': return <View key={key} role="separator" style={{ height: 1, marginVertical: 4, backgroundColor: colors.line }} />
      default: return body(token.raw.trimEnd())
    }
  })

  return (
    <View testID={testID} style={{ gap: 10 }}>
      {blocks(tokens, 0)}
      {openLink ? <Txt role="status" aria-live="polite" size={12} tone="muted" style={note ? undefined : { height: 0, marginTop: -10 }}>{note}</Txt> : null}
    </View>
  )
})
