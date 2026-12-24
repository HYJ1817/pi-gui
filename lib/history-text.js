// Shared by the GUI summary reader. The Pi history extension keeps its own
// copy because SEA materializes that directory without the rest of lib/.
export function hasHistoryText(entry) {
  const content = entry.message?.content;
  return typeof content === 'string' ? content.length > 0 : Array.isArray(content)
    && content.some(part => part?.type === 'text' && typeof part.text === 'string' && part.text.length > 0);
}
