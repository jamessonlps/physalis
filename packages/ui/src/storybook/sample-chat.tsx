import {
  chatContextOptions,
  chatHistory,
  chatNow,
  chatProviders,
  chatSelection,
  chatSuggestions,
  conversationTasks,
} from '#fixtures/chat';
import { ChatScreen } from '#screens/chat-screen';

import { logAction } from './csf';

export function SampleChat() {
  return (
    <ChatScreen
      state="ready"
      conversation={conversationTasks}
      conversations={chatHistory}
      now={chatNow}
      providers={chatProviders}
      selection={chatSelection}
      onSelectionChange={logAction('onSelectionChange')}
      context={[]}
      contextOptions={chatContextOptions}
      onAddContext={logAction('onAddContext')}
      onRemoveContext={logAction('onRemoveContext')}
      onAttachFiles={logAction('onAttachFiles')}
      suggestions={chatSuggestions}
      onSend={logAction('onSend')}
      onStop={logAction('onStop')}
      onNewConversation={logAction('onNewConversation')}
      onOpenConversation={logAction('onOpenConversation')}
      onRenameConversation={logAction('onRenameConversation')}
      onDeleteConversation={logAction('onDeleteConversation')}
      onOpenTask={logAction('onOpenTask')}
      onOpenCitation={logAction('onOpenCitation')}
      onCopyCode={logAction('onCopyCode')}
      onCopyAnswer={logAction('onCopyAnswer')}
      onSaveAsDoc={logAction('onSaveAsDoc')}
      onSaveAsTask={logAction('onSaveAsTask')}
      onRateAnswer={logAction('onRateAnswer')}
      onClose={logAction('onClose')}
    />
  );
}
