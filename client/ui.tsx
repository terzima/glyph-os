import { createContext, useContext, type ReactNode } from 'react'
import { Modal, Pressable, ScrollView, Text, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native'

const dark = {
  base: '#12161e', panel: '#191f2a', raised: '#222a38', ink: '#f2f5fd', muted: '#a3adc1',
  line: 'rgba(255,255,255,0.09)', soft: 'rgba(255,255,255,0.06)', accent: '#ffda64',
  hot: '#ffd23f', onHot: '#172033', mine: '#214abe', onMine: '#ffffff',
}
export type Colors = typeof dark
const light: Colors = {
  base: '#ffffff', panel: '#f4f6fa', raised: '#ffffff', ink: '#172033', muted: '#5a677b',
  line: 'rgba(23,32,51,0.12)', soft: 'rgba(23,32,51,0.06)', accent: '#0b47e5',
  hot: '#ffd23f', onHot: '#172033', mine: '#0b47e5', onMine: '#ffffff',
}
export const themes = { dark, light }
export type ThemeName = keyof typeof themes
export const ThemeContext = createContext<Colors>(dark)
export const useColors = () => useContext(ThemeContext)

type TxtProps = TextProps & { tone?: keyof Colors; size?: number; weight?: '400' | '500' | '600' | '700' }
export function Txt({ tone = 'ink', size = 14, weight = '400', style, ...props }: TxtProps) {
  const colors = useColors()
  return <Text {...props} style={[{ color: colors[tone], fontSize: size, lineHeight: Math.round(size * 1.5), fontWeight: weight }, style]} />
}

export type IconName = 'sidebar' | 'folder' | 'plus' | 'close' | 'back' | 'up' | 'down' | 'mic' | 'stop' | 'settings' | 'forward' | 'copy' | 'check'
export function Icon({ name, color, size = 18 }: { name: IconName; color: string; size?: number }) {
  const bar = (width: number, rotate = '0deg', extra: ViewStyle = {}) => (
    <View style={[{ position: 'absolute', width, height: 1.8, borderRadius: 1, backgroundColor: color, transform: [{ rotate }] }, extra]} />
  )
  const chevron = (rotate: string, extra: ViewStyle = {}) => (
    <View style={[{ position: 'absolute', width: size * 0.45, height: size * 0.45, borderLeftWidth: 1.8, borderTopWidth: 1.8, borderColor: color, transform: [{ rotate }] }, extra]} />
  )
  const shapes: Record<IconName, ReactNode> = {
    sidebar: <View style={{width:size,height:size*.83,borderRadius:3,borderWidth:1.5,borderColor:color}}>
      <View style={{width:size*.32,height:'100%',borderRightWidth:1.5,borderColor:color}} />
    </View>,
    folder: <View style={{width:size,height:size*.68,borderWidth:1.5,borderColor:color,borderRadius:3,marginTop:3}}>
      <View style={{position:'absolute',top:-4,left:-1,width:size*.47,height:3,borderTopLeftRadius:2,borderTopRightRadius:2,backgroundColor:color}} />
    </View>,
    plus: <>{bar(size * 0.75)}{bar(size * 0.75, '90deg')}</>,
    close: <>{bar(size * 0.75, '45deg')}{bar(size * 0.75, '-45deg')}</>,
    back: chevron('-45deg', { left: size * 0.34 }),
    forward: chevron('135deg', { right: size * 0.34 }),
    down: chevron('225deg', { top: size * 0.16 }),
    up: <>{chevron('45deg', { top: size * 0.17 })}{bar(size * 0.72, '90deg')}</>,
    mic: <>
      <View style={{ position:'absolute', top:0, width:size*.4, height:size*.65, borderRadius:size*.2, borderWidth:1.6, borderColor:color }} />
      <View style={{ position:'absolute', top:size*.38, width:size*.75, height:size*.45, borderBottomLeftRadius:size*.38, borderBottomRightRadius:size*.38, borderWidth:1.6, borderTopWidth:0, borderColor:color }} />
      {bar(size*.2, '90deg', { top:size*.86 })}
    </>,
    stop: <View style={{ width: size * 0.6, height: size * 0.6, borderRadius: 2, backgroundColor: color }} />,
    copy: <>
      <View style={{ position: 'absolute', top: size * 0.1, left: size * 0.1, width: size * 0.55, height: size * 0.55, borderRadius: size * 0.14, borderWidth: 1.6, borderColor: color, opacity: 0.55 }} />
      <View style={{ position: 'absolute', top: size * 0.33, left: size * 0.33, width: size * 0.55, height: size * 0.55, borderRadius: size * 0.14, borderWidth: 1.6, borderColor: color }} />
    </>,
    check: <View style={{ width: size * 0.38, height: size * 0.7, marginTop: -size * 0.14, borderRightWidth: 1.8, borderBottomWidth: 1.8, borderColor: color, transform: [{ rotate: '45deg' }] }} />,
    settings: [0.2, 0.5, 0.8].map((top, i) => (
      <View key={top} style={{ position: 'absolute', top: size * top - 1, left: 1, right: 1, height: 1.8, backgroundColor: color, borderRadius: 1 }}>
        <View style={{ position: 'absolute', top: -1.8, left: i === 1 ? '62%' : '18%', width: 5.4, height: 5.4, borderRadius: 3, backgroundColor: color }} />
      </View>
    )),
  }
  return <View aria-hidden style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>{shapes[name]}</View>
}

/** Exploratory Glyph mark: two rounded squares make the bloom. */
export function Logo({ size = 28 }: { size?: number }) {
  const ink = '#172033'
  const petal = { position: 'absolute', width: size * 0.8, height: size * 0.8, borderRadius: size * 0.24, backgroundColor: '#ffd23f' } as const
  const eye = { width: size * 0.07, height: size * 0.12, borderRadius: size * 0.04, backgroundColor: ink }
  return (
    <View aria-hidden style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={petal} />
      <View style={[petal, { transform: [{ rotate: '45deg' }] }]} />
      <View style={{ flexDirection: 'row', gap: size * 0.2 }}><View style={eye} /><View style={eye} /></View>
      <View style={{ width: size * 0.28, height: size * 0.14, marginTop: size * 0.03, borderBottomWidth: Math.max(1.5, size * 0.06), borderColor: ink, borderBottomLeftRadius: size, borderBottomRightRadius: size }} />
    </View>
  )
}

const tints = ['#ffe17d', '#97dfcc', '#9bccff', '#ccd8ea']
export function Avatar({ emoji, index, size = 38 }: { emoji: string; index: number; size?: number }) {
  return (
    <View aria-hidden style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: tints[Math.max(0, index) % tints.length] }}>
      <Text style={{ fontSize: size * 0.5, lineHeight: size * 0.7, color: '#172033' }}>{emoji}</Text>
    </View>
  )
}

type ButtonProps = {
  onPress(): void
  /** Accessible name. Required when the visible content is only an icon. */
  label: string
  testID?: string
  kind?: 'plain' | 'soft' | 'primary'
  icon?: IconName
  iconOnly?: boolean
  tone?: keyof Colors
  disabled?: boolean
  /** Extends the touch area of a compact button on native. */
  hitSlop?: number
  children?: ReactNode
  style?: StyleProp<ViewStyle>
}
export function Button({ onPress, label, testID, kind = 'plain', icon, iconOnly, tone, disabled, hitSlop, children, style }: ButtonProps) {
  const colors = useColors()
  const ink = tone ?? (kind === 'primary' ? 'onHot' : 'ink')
  return (
    <Pressable
      role="button" aria-label={label} testID={testID} disabled={disabled} hitSlop={hitSlop} onPress={onPress}
      style={(state) => {
        const lit = state.pressed || (state as { hovered?: boolean }).hovered
        return [
          { minHeight: 40, minWidth: 40, paddingHorizontal: iconOnly ? 0 : 13, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, outlineColor: colors.accent },
          { backgroundColor: kind === 'primary' ? colors.hot : kind === 'soft' || lit ? colors.soft : 'transparent', opacity: disabled ? 0.45 : kind === 'primary' && lit ? 0.88 : 1 },
          style,
        ]
      }}
    >
      {icon ? <Icon name={icon} color={colors[ink]} size={iconOnly ? 18 : 14} /> : null}
      {children ?? (iconOnly ? null : <Txt tone={ink} weight={kind === 'primary' ? '600' : '500'}>{label}</Txt>)}
    </Pressable>
  )
}

/** aria-current is valid on the web but missing from React Native's types. */
export const currentPage = (current: boolean): object => (current ? { 'aria-current': 'page' } : {})

type SheetProps = {
  title: string
  testID: string
  narrow: boolean
  /** Fixed, larger frame for editors, so switching sections does not resize it. */
  tall?: boolean
  /** Stay in view above and below the scrolling content. */
  header?: ReactNode
  footer?: ReactNode
  /** Changing this starts the content at the top again. */
  page?: string
  onClose(): void
  children: ReactNode
}
export function Sheet({ title, testID, narrow, tall, header, footer, page, onClose, children }: SheetProps) {
  const colors = useColors()
  return (
    // React Native Web ignores Escape and focus trapping until an entry animation ends, so there is none.
    <Modal transparent animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: narrow ? 'flex-end' : 'center', padding: narrow ? 0 : 20, backgroundColor: 'rgba(6,10,18,0.62)' }}>
        <Pressable aria-hidden tabIndex={-1} onPress={onClose} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
        <View testID={testID} style={{ width: '100%', maxWidth: narrow ? undefined : tall ? 620 : 440, height: tall ? '90%' : undefined, maxHeight: tall && !narrow ? 720 : '90%', backgroundColor: colors.panel, borderRadius: 22, borderBottomLeftRadius: narrow ? 0 : 22, borderBottomRightRadius: narrow ? 0 : 22 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 22, paddingRight: 12, paddingTop: 14 }}>
            <Txt role="heading" size={19} weight="600" style={{ flex: 1, letterSpacing: -0.4 }}>{title}</Txt>
            <Button label="Close" icon="close" iconOnly tone="muted" testID="sheet-close" onPress={onClose} />
          </View>
          {header}
          <ScrollView key={page} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: tall ? 1 : undefined, paddingHorizontal: 22, paddingTop: 8, paddingBottom: 24, gap: 14 }}>
            {children}
          </ScrollView>
          {footer}
        </View>
      </View>
    </Modal>
  )
}
