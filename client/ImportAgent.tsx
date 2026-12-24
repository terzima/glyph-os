// Native build. The web build uses ImportAgent.web.tsx; both export the same names.
import { View } from 'react-native'
import type { AgentImport } from '../contracts'
import { Button, Txt } from './ui'

export type ImportAgentProps = {
  /** Called once per press. Resolve only after the agent exists, then unmount. A rejection keeps the preview open. */
  onImport(data: AgentImport): Promise<void>
  onCancel(): void
}

export function ImportAgent({ onCancel }: ImportAgentProps) {
  return (
    <View testID="import-agent" style={{ gap: 10 }}>
      <Txt testID="import-unavailable">Importing an agent folder isn’t available on this device yet. Use the Mac app.</Txt>
      <Button kind="soft" label="Back" testID="import-cancel" onPress={onCancel} />
    </View>
  )
}
