import type { KeyObject } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags, escapeMarkdown,
  type ButtonInteraction, type MessageEditOptions,
} from 'discord.js';
import { fallbackOptions } from './card-body.ts';
import { allowedMentions } from './delivery.ts';
import { queueVerificationFeedback, recordClick, sameAsk, type AskRevision, type Card, type Policy, type Receipt } from './core.ts';

export const approvalPrefix = 'orca:v1:';

export function buttons(request: string, url: string, options?: string[]) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    (options ?? fallbackOptions).map((label, index) =>
      new ButtonBuilder()
        .setCustomId(approvalPrefix + request + ':' + (options ? index : label.toLowerCase()))
        .setLabel(clip(label, 80))
        .setStyle(index === 0 ? ButtonStyle.Success : ButtonStyle.Secondary)),
  );
  if (!url) return [row];
  const other = new ButtonBuilder().setURL(url).setLabel(options ? 'Other: open in Orca' : 'Other').setStyle(ButtonStyle.Link);
  return row.components.length < 5
    ? [row.addComponents(other)]
    : [row, new ActionRowBuilder<ButtonBuilder>().addComponents(other)];
}

export function clip(text: string, max: number) {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}


function decisionLabel(receipt: Receipt) {
  if (receipt.choice === 'approve') return '✅ Approve';
  if (receipt.choice === 'hold') return '⏸ Hold';
  return escapeMarkdown(clip((receipt.optionLabel ?? '').replace(/\s+/g, ' '), 160));
}

function cardFeedback(receipt: Receipt, status: string) {
  return {
    content: `${decisionLabel(receipt)} recorded by <@${receipt.user}> at <t:${Math.floor(receipt.time / 1000)}:f>${receipt.audit ? ' · Audit mode' : ''}\n${status}`,
    components: [],
    allowedMentions,
  } satisfies MessageEditOptions;
}

type ApprovalInteraction = Pick<ButtonInteraction,
  'customId' | 'user' | 'message' | 'applicationId' | 'guildId' | 'channelId' | 'id' | 'deferReply' | 'editReply'>;

export async function handleApproval(interaction: ApprovalInteraction, dependencies: {
  db: DatabaseSync; policy: Policy; key: KeyObject; botId: string | undefined;
  currentAsk: (item: string) => Promise<AskRevision>;
  editing: Set<string>;
}) {
  const { db, policy, key, botId, currentAsk, editing } = dependencies;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = (content: string) => interaction.editReply({ content, allowedMentions });
  if (interaction.user.id !== policy.ownerId) return reply('Only the configured owner can decide this card.');
  const [, , request, choice, extra] = interaction.customId.split(':');
  if (extra !== undefined || interaction.message.author.id !== botId) return reply('Invalid approval card.');

  const stored = db.prepare('SELECT card, receipt FROM cards WHERE request = ?').get(request ?? '');
  if (!stored) return reply('This approval card is unavailable.');
  if (stored.receipt) return reply('A decision has already been recorded for this card.');
  const card: Card = JSON.parse(String(stored.card));
  if (Date.now() >= card.expires) return reply('This approval card has expired.');

  const expected = buttons(request, card.otherUrl, card.options);
  const rows = interaction.message.components;
  if (rows.length !== expected.length || !rows.every((row, i) => {
    const specs = expected[i].toJSON().components;
    return row.type === ComponentType.ActionRow && row.components.length === specs.length &&
      row.components.every((button, j) => {
        const spec = specs[j];
        return button.type === ComponentType.Button && button.style === spec.style &&
          button.label === ('label' in spec ? spec.label : null) && !button.disabled &&
          button.customId === ('custom_id' in spec ? spec.custom_id : null) &&
          button.url === ('url' in spec ? spec.url : null);
      });
  })) return reply('Invalid approval card.');

  let revision;
  try {
    revision = await currentAsk(card.item);
  } catch {
    return reply('The Orca ask could not be confirmed as pending. No decision was recorded.');
  }
  if (!sameAsk(card, revision)) return reply('The Orca ask has changed. Use the current approval card.');

  const embed = interaction.message.embeds[0];
  let receipt;
  try {
    receipt = recordClick(db, {
      request, choice, app: interaction.applicationId, guild: interaction.guildId,
      channel: interaction.channelId, message: interaction.message.id, user: interaction.user.id,
      interaction: interaction.id, title: embed?.title ?? '', description: embed?.description ?? '',
      otherUrl: card.otherUrl,
    }, policy, key, policy.audit ?? false, Date.now());
  } catch (error) {
    if (error instanceof Error && error.message === 'Card expired') return reply('This approval card has expired.');
    if (error instanceof Error && error.message.endsWith('already decided')) {
      return reply('A decision has already been recorded for this card.');
    }
    return reply('This decision could not be recorded.');
  }

  editing.add(request);
  try {
    await Promise.all([
      interaction.message.edit(cardFeedback(receipt, 'Waiting for verification.')).catch(() => {
        console.error('Could not update the approval card', request);
      }),
      reply(`${decisionLabel(receipt)} recorded. Waiting for verification.`).catch(() => {
        console.error('Could not confirm the Discord decision', request);
      }),
    ]);
  } finally {
    editing.delete(request);
  }
}

/** Recover missing feedback by looking up replay markers for retained cards. */
export function recoverVerificationFeedback(db: DatabaseSync, botAddress: string, audit: boolean) {
  const rows = db.prepare(`
    SELECT consumed.request, consumed.interaction, cards.receipt
    FROM bridge.cards AS cards CROSS JOIN consumed USING (request)
    LEFT JOIN verification_feedback USING (request)
    WHERE cards.receipt IS NOT NULL
      AND (verification_feedback.status IS NULL OR verification_feedback.status LIKE 'Rejected:%')
  `).all();
  for (const row of rows) {
    const envelope = JSON.parse(String(row.receipt));
    const receipt: Receipt = JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8'));
    if (receipt.request === row.request && receipt.interaction === row.interaction) {
      queueVerificationFeedback(db, receipt, `Verified by ${botAddress}.`, audit, true);
    }
  }
}

export async function deliverVerificationFeedback(db: DatabaseSync, editing: Set<string>, app: string,
  edit: (channel: string, message: string, feedback: ReturnType<typeof cardFeedback>) => Promise<unknown>) {
  const rows = db.prepare(`
    SELECT receipt, status FROM verification_feedback
    WHERE delivered = 0 AND (status NOT LIKE 'Rejected:%'
      OR NOT EXISTS (SELECT 1 FROM consumed WHERE consumed.request = verification_feedback.request))
  `).all();
  for (const row of rows) {
    const receipt: Receipt = JSON.parse(String(row.receipt));
    const status = String(row.status);
    if (receipt.app !== app || editing.has(receipt.request)) continue;
    try {
      await edit(receipt.thread ?? receipt.channel, receipt.message, cardFeedback(receipt, status));
      db.prepare('UPDATE verification_feedback SET delivered = 1 WHERE request = ? AND status = ?')
        .run(receipt.request, status);
    } catch {
      console.error('Verification feedback will retry', receipt.request);
    }
  }
}
