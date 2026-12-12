// Reaction awareness for kestrel-discord.
//
// Reactions never wake kestrel on their own. They ride along with the next
// prompt in two ways:
//   1. Messages inside the recent-history window show their reactions inline.
//   2. Reactions added to kestrel's own older messages (outside that window)
//      are buffered per channel and flushed into the next prompt.

export type ReactionCount = { emoji: string; count: number };

// Custom emoji render as :name:, unicode emoji as themselves.
export function emojiLabel(emoji: { id?: string | null; name?: string | null }): string {
  if (emoji.id) return `:${emoji.name || "emoji"}:`;
  return emoji.name || "?";
}

export function formatReactions(reactions: ReactionCount[]): string {
  const shown = reactions.filter((r) => r.count > 0);
  if (shown.length === 0) return "";
  const parts = shown.map((r) => (r.count > 1 ? `${r.emoji} x${r.count}` : r.emoji));
  return ` [reactions: ${parts.join(", ")}]`;
}

type PendingReaction = {
  messageId: string;
  snippet: string;
  emoji: string;
  user: string;
  removed: boolean;
};

export class ReactionBuffer {
  private byChannel = new Map<string, PendingReaction[]>();
  constructor(private perChannelLimit = 20) {}

  add(channelId: string, r: PendingReaction): void {
    const list = this.byChannel.get(channelId) || [];
    // A remove cancels a pending add of the same emoji by the same user.
    const twin = list.findIndex(
      (p) => p.messageId === r.messageId && p.emoji === r.emoji && p.user === r.user && p.removed !== r.removed,
    );
    if (twin >= 0) list.splice(twin, 1);
    else list.push(r);
    while (list.length > this.perChannelLimit) list.shift();
    if (list.length === 0) this.byChannel.delete(channelId);
    else this.byChannel.set(channelId, list);
  }

  // Returns the note for the next prompt and clears the channel's buffer.
  // Messages already shown in the history window are skipped, since their
  // reactions are rendered inline there.
  flush(channelId: string, skipMessageIds: Set<string> = new Set()): string {
    const list = this.byChannel.get(channelId) || [];
    this.byChannel.delete(channelId);
    const lines = list
      .filter((p) => !skipMessageIds.has(p.messageId))
      .map((p) => `${p.user} ${p.removed ? "removed" : "reacted"} ${p.emoji} on kestrel: "${p.snippet}"`);
    if (lines.length === 0) return "";
    return `[reactions on your earlier messages since last turn]\n${lines.join("\n")}\n`;
  }

  size(channelId: string): number {
    return (this.byChannel.get(channelId) || []).length;
  }
}

export function snippetOf(text: string, maxLen = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat;
}
